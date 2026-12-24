import type * as THREE from 'three';
import { OTS_CAMERA, ROOM } from '../game/config';

/** Camera rig states (§6.5). Menu, free cam and cinematic states come later. */
export type OtsState = 'ots_follow' | 'ots_aim';

export interface OtsTarget {
  /** The player's point on the floor, in metres. */
  readonly root: THREE.Vector3;
  /** Facing around Y in radians. 0 faces +Z. */
  readonly yaw: number;
  /** Where the reticle is, while aiming. Ignored in follow. */
  readonly aimPoint?: THREE.Vector3;
  /** Look up and down in radians, positive up. The camera orbits the shoulder to follow it. */
  readonly pitch?: number;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Critically damped spring step (the Unity SmoothDamp form). Frame-rate independent and never
 * overshoots. A `dt` of zero returns the current value unchanged.
 */
export function smoothDamp(
  current: number,
  target: number,
  velocity: number,
  smoothTime: number,
  dt: number,
): { value: number; velocity: number } {
  const omega = 2 / Math.max(1e-4, smoothTime);
  const x = omega * Math.max(0, dt);
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  return {
    value: target + (change + temp) * decay,
    velocity: (velocity - omega * temp) * decay,
  };
}

const clamp = (value: number, most: number): number => Math.min(most, Math.max(-most, value));

/** Over-the-shoulder camera: follows the player, zooms and shifts over the right shoulder when aiming. */
export class OtsRig {
  readonly position: Vec3;
  readonly lookAt: Vec3;
  fov: number;
  state: OtsState = 'ots_follow';
  private positionVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  private lookVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  private fovVelocity = 0;

  constructor(target: OtsTarget) {
    const goal = this.goal(target);
    this.position = { ...goal.position };
    this.lookAt = { ...goal.lookAt };
    this.fov = goal.fov;
  }

  setState(state: OtsState): void {
    this.state = state;
  }

  /** Puts the camera on its goal at once, with no motion. Use it when the camera first takes over. */
  snap(target: OtsTarget): void {
    const goal = this.goal(target);
    Object.assign(this.position, goal.position);
    Object.assign(this.lookAt, goal.lookAt);
    this.fov = goal.fov;
    this.positionVelocity = { x: 0, y: 0, z: 0 };
    this.lookVelocity = { x: 0, y: 0, z: 0 };
    this.fovVelocity = 0;
  }

  update(dt: number, target: OtsTarget): void {
    const goal = this.goal(target);
    const { positionSmoothTime, lookSmoothTime, fovSmoothTime } = OTS_CAMERA;
    for (const axis of ['x', 'y', 'z'] as const) {
      const p = smoothDamp(
        this.position[axis],
        goal.position[axis],
        this.positionVelocity[axis],
        positionSmoothTime,
        dt,
      );
      this.position[axis] = p.value;
      this.positionVelocity[axis] = p.velocity;
      const l = smoothDamp(
        this.lookAt[axis],
        goal.lookAt[axis],
        this.lookVelocity[axis],
        lookSmoothTime,
        dt,
      );
      this.lookAt[axis] = l.value;
      this.lookVelocity[axis] = l.velocity;
    }
    const f = smoothDamp(this.fov, goal.fov, this.fovVelocity, fovSmoothTime, dt);
    this.fov = f.value;
    this.fovVelocity = f.velocity;
  }

  /** Copies the rig onto a three.js camera. */
  apply(camera: THREE.PerspectiveCamera): void {
    camera.position.set(this.position.x, this.position.y, this.position.z);
    camera.lookAt(this.lookAt.x, this.lookAt.y, this.lookAt.z);
    camera.fov = this.fov;
    camera.updateProjectionMatrix();
  }

  private goal(target: OtsTarget): { position: Vec3; lookAt: Vec3; fov: number } {
    const aiming = this.state === 'ots_aim';
    const s = aiming ? OTS_CAMERA.aim : OTS_CAMERA.follow;
    // Forward is +Z at yaw 0. Right is forward crossed with up, so the player's right is -X.
    const forward = { x: Math.sin(target.yaw), z: Math.cos(target.yaw) };
    const right = { x: -Math.cos(target.yaw), z: Math.sin(target.yaw) };
    const { root } = target;
    // Pitch orbits the camera about the shoulder: looking up drops the camera and raises the
    // look point, so the player stays framed. At pitch 0 this is the plain follow or aim offset.
    const pitch = target.pitch ?? 0;
    const back = s.back * Math.cos(pitch);
    const position = {
      x: root.x - forward.x * back + right.x * s.shoulder,
      y: root.y + s.height - s.back * Math.sin(pitch),
      z: root.z - forward.z * back + right.z * s.shoulder,
    };
    const lookAt =
      aiming && target.aimPoint !== undefined
        ? { x: target.aimPoint.x, y: target.aimPoint.y, z: target.aimPoint.z }
        : {
            x: root.x + forward.x * OTS_CAMERA.lookAhead,
            y: root.y + s.lookHeight + Math.tan(pitch) * (OTS_CAMERA.lookAhead + s.back),
            z: root.z + forward.z * OTS_CAMERA.lookAhead,
          };
    // In front of the walls: with his back to one, it closes in over his shoulder and rises a little.
    // The view moves along with it, so the reticle keeps its line.
    const x = clamp(position.x, ROOM.halfWidth - OTS_CAMERA.wallGap) - position.x;
    const z = clamp(position.z, ROOM.depth - OTS_CAMERA.wallGap) - position.z;
    const y = Math.hypot(x, z) * OTS_CAMERA.wallRise;
    for (const point of [position, lookAt]) {
      point.x += x;
      point.y += y;
      point.z += z;
    }
    return { position, lookAt, fov: s.fov };
  }
}
