import * as THREE from 'three';
import { GAZE } from '../game/config';
import { bodyUniformsOf, type BodyUniforms } from './body-shading';
import { approach } from './eye-state';
import { eyeUniformsOf, type EyeUniforms } from './eye-material';

/**
 * Bodhi's gaze. The head turns toward the player, never past `GAZE.yawLimitDeg` of neck twist
 * (so it cannot look behind itself) and a little up and down; the face eye then slides inside the
 * hood by whatever the head cannot cover, like an iris in its socket. The hand eyes stay on the
 * palms, and only their pupils move.
 *
 * The head turn is done in the body shader (a twist across the neck, see body-shading). This sets
 * its angles, and carries the face eye and the hood void with the head.
 */

const DEG = Math.PI / 180;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** An angle brought into -pi to pi. */
export function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export interface GazeAngles {
  /** Where the target is, from the eye: yaw (positive toward +x, from +z) and pitch (positive up). */
  yaw: number;
  pitch: number;
}

/** The yaw and pitch of `target` as seen from `from`, with the figure facing +z. */
export function anglesTo(from: THREE.Vector3, target: THREE.Vector3): GazeAngles {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const dz = target.z - from.z;
  return { yaw: Math.atan2(dx, dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

/** The head's goal for a target at `wanted`: the target angles held inside the neck's limits. */
export function headGoal(
  wanted: GazeAngles,
  limits: { yaw: number; up: number; down: number },
): GazeAngles {
  return {
    yaw: clamp(wanted.yaw, -limits.yaw, limits.yaw),
    pitch: clamp(wanted.pitch, -limits.down, limits.up),
  };
}

/**
 * Where the eye sits in its socket, from -1 to 1 across and up, for the gap between the target
 * and where the head points (radians). The vector is held inside the unit circle.
 */
export function socketOffset(
  gapYaw: number,
  gapPitch: number,
  range: number,
): { x: number; y: number } {
  const x = clamp(gapYaw / range, -1, 1);
  const y = clamp(gapPitch / range, -1, 1);
  const length = Math.hypot(x, y);
  return length > 1 ? { x: x / length, y: y / length } : { x, y };
}

/**
 * Where a hand eye's pupil goes, in the eye's own coordinates, for a target direction (unit) given
 * as its parts across, up and out of the eye. `reach` is the most it moves (a share of the radius).
 */
export function pupilOffset(across: number, up: number, reach: number): { x: number; y: number } {
  const length = Math.hypot(across, up);
  if (length < 1e-6) return { x: 0, y: 0 };
  // Sine of the angle from straight out, so a target at the side reaches the edge, scaled for
  // looks past about 80 degrees.
  const share = Math.min(1, length / Math.sin(80 * DEG));
  return { x: (across / length) * share * reach, y: (up / length) * share * reach };
}

interface HandEye {
  mesh: THREE.Mesh;
  uniforms: EyeUniforms;
  across: THREE.Vector3;
  up: THREE.Vector3;
  look: THREE.Vector2;
}

export class BodhiGaze {
  /** Turn the whole gaze off (the head and eyes return to rest). */
  enabled: boolean = GAZE.on;
  /** Neck limit in degrees, adjustable from the debug panel. */
  yawLimitDeg: number = GAZE.yawLimitDeg;

  private readonly body: BodyUniforms[] = [];
  private faceEye: THREE.Mesh | undefined;
  private readonly faceRest = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
  private readonly handEyes: HandEye[] = [];
  private readonly pivot = new THREE.Vector3();
  private readonly hood = {
    axis: new THREE.Vector3(),
    up: new THREE.Vector3(),
    side: new THREE.Vector3(),
  };
  private readonly state = { yaw: 0, pitch: 0, eyeX: 0, eyeY: 0 };

  private readonly target = new THREE.Vector3();
  private readonly local = new THREE.Vector3();
  private readonly turn = new THREE.Matrix4();
  private readonly turnQuat = new THREE.Quaternion();
  private readonly worldQuat = new THREE.Quaternion();
  private readonly tmp = new THREE.Vector3();
  private readonly across = new THREE.Vector3();
  private readonly upDir = new THREE.Vector3();
  private readonly facing = new THREE.Vector3();
  private readonly socket = new THREE.Vector3();
  private readonly shift = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  /** The head bone's movement from rest (BodhiBody.headFrame), in the body's frame; identity if none. */
  private readonly headFrame = new THREE.Matrix4();
  private readonly headQuat = new THREE.Quaternion();

  constructor(private readonly figure: THREE.Object3D) {
    figure.updateMatrixWorld(true);
    let bodyMesh: THREE.Mesh | undefined;
    figure.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.name.startsWith('eye_face')) {
        this.faceEye ??= obj;
        return;
      }
      if (obj.name.startsWith('eye_arm')) {
        const uniforms = eyeUniformsOf(obj.material as THREE.Material);
        const frame = obj.userData.eyeFrame as
          { across: THREE.Vector3; up: THREE.Vector3 } | undefined;
        if (uniforms && frame) {
          this.handEyes.push({
            mesh: obj,
            uniforms,
            across: frame.across.clone(),
            up: frame.up.clone(),
            look: new THREE.Vector2(),
          });
        }
        return;
      }
      const material = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const uniforms = material ? bodyUniformsOf(material) : undefined;
      if (uniforms) {
        this.body.push(uniforms);
        bodyMesh ??= obj;
      }
    });
    if (bodyMesh) {
      // The pivot in figure space: the mesh's own coordinates carried by its node transform.
      this.pivot.set(GAZE.pivot.x, GAZE.pivot.y, GAZE.pivot.z).applyMatrix4(bodyMesh.matrix);
    }
    if (this.faceEye) {
      this.faceRest.position.copy(this.faceEye.position);
      this.faceRest.quaternion.copy(this.faceEye.quaternion);
      const uniforms = this.body[0];
      if (uniforms) {
        this.hood.axis.copy(uniforms.uHoodAxis.value);
        this.hood.up.copy(uniforms.uHoodUp.value);
        this.hood.side.copy(uniforms.uHoodSide.value);
      }
    }
  }

  /** Follows a rigged head (BodhiBody.headFrame): the hood void moves with the head bone. */
  setHeadFrame(frame: THREE.Matrix4): void {
    this.headFrame.copy(frame);
  }

  /** Whether there is a head to turn (a face eye and a body with the shader). */
  get hasHead(): boolean {
    return this.faceEye !== undefined && this.body.length > 0;
  }

  /** The head's current turn in radians: yaw (positive toward +x) and pitch up (positive looks up). */
  get headAngles(): GazeAngles {
    return { yaw: this.state.yaw, pitch: this.state.pitch };
  }

  /** Moves the head and eyes toward `targetWorld` (a world position), or back to rest when null. */
  update(dt: number, targetWorld: THREE.Vector3 | null): void {
    const live = this.enabled && targetWorld !== null;
    if (this.hasHead && this.faceEye) this.updateHead(dt, live ? targetWorld : null, this.faceEye);
    this.updateHands(dt, live ? targetWorld : null);
  }

  private updateHead(dt: number, targetWorld: THREE.Vector3 | null, eye: THREE.Mesh): void {
    const limits = {
      yaw: this.yawLimitDeg * DEG,
      up: GAZE.pitchUpDeg * DEG,
      down: GAZE.pitchDownDeg * DEG,
    };
    let goal: GazeAngles = { yaw: 0, pitch: 0 };
    let gap = { yaw: 0, pitch: 0 };
    if (targetWorld) {
      this.figure.updateWorldMatrix(true, false);
      this.local.copy(this.target.copy(targetWorld));
      this.figure.worldToLocal(this.local);
      const wanted = anglesTo(this.faceRest.position, this.local);
      goal = headGoal(wanted, limits);
      // The gap is measured from where the head points now, so the eye leads and the head catches up.
      gap = { yaw: wrapAngle(wanted.yaw - this.state.yaw), pitch: wanted.pitch - this.state.pitch };
    }
    this.state.yaw = approach(this.state.yaw, goal.yaw, GAZE.headRate, dt);
    this.state.pitch = approach(this.state.pitch, goal.pitch, GAZE.headRate, dt);
    const offset = socketOffset(gap.yaw, gap.pitch, GAZE.eyeRangeDeg * DEG);
    this.state.eyeX = approach(this.state.eyeX, offset.x, GAZE.eyeRate, dt);
    this.state.eyeY = approach(this.state.eyeY, offset.y, GAZE.eyeRate, dt);

    // The head's turn, as the shader applies it: pitch first (positive looks down), then yaw.
    const shaderPitch = -this.state.pitch;
    for (const uniforms of this.body) uniforms.uHeadAngles.value.set(this.state.yaw, shaderPitch);
    this.turn
      .makeRotationY(this.state.yaw)
      .multiply(new THREE.Matrix4().makeRotationX(shaderPitch));
    this.turnQuat.setFromRotationMatrix(this.turn);

    // The socket's middle turns with the head; the eye slides from it, across and up the head's face.
    this.socket
      .copy(this.faceRest.position)
      .sub(this.pivot)
      .applyMatrix4(this.turn)
      .add(this.pivot);
    this.across.set(1, 0, 0).applyQuaternion(this.turnQuat);
    this.upDir.set(0, 1, 0).applyQuaternion(this.turnQuat);
    // The eye rests a little below the socket's middle, and travels inside the bowl the hood leaves
    // for it: little upward, more downward (see GAZE.socketDrop).
    const eyeUp = this.state.eyeY * (this.state.eyeY > 0 ? GAZE.socketUp : GAZE.socketDown);
    this.shift
      .copy(this.across)
      .multiplyScalar(this.state.eyeX * GAZE.socketAcross)
      .addScaledVector(this.upDir, eyeUp - GAZE.socketDrop);
    eye.position.copy(this.socket).add(this.shift);
    eye.quaternion.copy(this.turnQuat).multiply(this.faceRest.quaternion);

    // The hood void stays on the socket (not on the eye), and turns with the head.
    this.figure.getWorldScale(this.scale);
    this.tmp.copy(this.socket).applyMatrix4(this.headFrame);
    this.figure.localToWorld(this.tmp);
    this.headQuat.setFromRotationMatrix(this.headFrame);
    for (const uniforms of this.body) {
      uniforms.uHoodCentre.value.copy(this.tmp);
      uniforms.uHoodAxis.value
        .copy(this.hood.axis)
        .applyQuaternion(this.turnQuat)
        .applyQuaternion(this.headQuat);
      uniforms.uHoodUp.value
        .copy(this.hood.up)
        .applyQuaternion(this.turnQuat)
        .applyQuaternion(this.headQuat);
      uniforms.uHoodSide.value
        .copy(this.hood.side)
        .applyQuaternion(this.turnQuat)
        .applyQuaternion(this.headQuat);
      uniforms.uHoodScale.value = this.scale.x;
    }
  }

  private updateHands(dt: number, targetWorld: THREE.Vector3 | null): void {
    for (const eye of this.handEyes) {
      let wantX = 0;
      let wantY = 0;
      if (targetWorld) {
        eye.mesh.updateWorldMatrix(true, false);
        eye.mesh.getWorldQuaternion(this.worldQuat);
        eye.mesh.getWorldPosition(this.tmp);
        this.facing.copy(targetWorld).sub(this.tmp).normalize();
        this.across.copy(eye.across).applyQuaternion(this.worldQuat);
        this.upDir.copy(eye.up).applyQuaternion(this.worldQuat);
        const offset = pupilOffset(
          this.facing.dot(this.across),
          this.facing.dot(this.upDir),
          GAZE.pupilShift,
        );
        wantX = offset.x;
        wantY = offset.y;
      }
      eye.look.x = approach(eye.look.x, wantX, GAZE.eyeRate, dt);
      eye.look.y = approach(eye.look.y, wantY, GAZE.eyeRate, dt);
      eye.uniforms.uLook.value.copy(eye.look);
    }
  }
}
