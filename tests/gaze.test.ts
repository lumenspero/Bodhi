import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyBodyShading, bodyUniformsOf, fitHoodVoid } from '../src/fx/body-shading';
import { applyEyeMaterial, eyeUniformsOf } from '../src/fx/eye-material';
import {
  BodhiGaze,
  anglesTo,
  headGoal,
  pupilOffset,
  socketOffset,
  wrapAngle,
} from '../src/fx/gaze';
import { GAZE } from '../src/game/config';

const DEG = Math.PI / 180;
const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

describe('gaze maths', () => {
  it('reads the yaw and pitch of a target, facing +z', () => {
    const from = v(0, 1, 0);
    expect(anglesTo(from, v(0, 1, 5)).yaw).toBeCloseTo(0);
    expect(anglesTo(from, v(5, 1, 0)).yaw).toBeCloseTo(Math.PI / 2);
    expect(anglesTo(from, v(-5, 1, 5)).yaw).toBeCloseTo(-Math.PI / 4);
    expect(anglesTo(from, v(0, 6, 5)).pitch).toBeCloseTo(Math.PI / 4);
    expect(anglesTo(from, v(0, -4, 5)).pitch).toBeCloseTo(-Math.PI / 4);
  });

  it("holds the head inside the neck limits, toward the target's side", () => {
    const limits = { yaw: 75 * DEG, up: 28 * DEG, down: 18 * DEG };
    expect(headGoal({ yaw: 30 * DEG, pitch: 0 }, limits).yaw).toBeCloseTo(30 * DEG);
    expect(headGoal({ yaw: 120 * DEG, pitch: 0 }, limits).yaw).toBeCloseTo(75 * DEG);
    expect(headGoal({ yaw: -170 * DEG, pitch: 0 }, limits).yaw).toBeCloseTo(-75 * DEG);
    expect(headGoal({ yaw: 0, pitch: 60 * DEG }, limits).pitch).toBeCloseTo(28 * DEG);
    expect(headGoal({ yaw: 0, pitch: -60 * DEG }, limits).pitch).toBeCloseTo(-18 * DEG);
  });

  it('puts the eye at the edge of its socket when the head cannot cover the gap', () => {
    const range = 35 * DEG;
    expect(socketOffset(0, 0, range)).toEqual({ x: 0, y: 0 });
    expect(socketOffset(17.5 * DEG, 0, range).x).toBeCloseTo(0.5);
    const edge = socketOffset(100 * DEG, 100 * DEG, range);
    expect(Math.hypot(edge.x, edge.y)).toBeCloseTo(1);
    expect(socketOffset(-50 * DEG, 0, range).x).toBeCloseTo(-1);
  });

  it("moves a hand eye's pupil toward the target, never past its reach", () => {
    expect(pupilOffset(0, 0, 0.5)).toEqual({ x: 0, y: 0 });
    const right = pupilOffset(0.5, 0, 0.5);
    expect(right.x).toBeGreaterThan(0);
    expect(right.y).toBeCloseTo(0);
    const side = pupilOffset(1, 0, 0.5);
    expect(Math.hypot(side.x, side.y)).toBeCloseTo(0.5);
    const up = pupilOffset(0, -0.9, 0.5);
    expect(up.y).toBeLessThan(0);
    expect(Math.hypot(up.x, up.y)).toBeLessThanOrEqual(0.5 + 1e-9);
  });

  it('wraps angles', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 5);
    expect(wrapAngle((-3 * Math.PI) / 2)).toBeCloseTo(Math.PI / 2, 5);
  });
});

/** A small Bodhi: a body with a face eye, and an arm with a palm eye, in a figure. */
function rig(): {
  figure: THREE.Group;
  face: THREE.Mesh;
  hand: THREE.Mesh;
  bodyMaterial: THREE.Material;
} {
  const figure = new THREE.Group();
  const bodyRoot = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 12),
    new THREE.MeshStandardMaterial(),
  );
  body.name = 'bodhi_body';
  body.scale.setScalar(0.5);
  body.position.set(0, -0.4, 0);
  const face = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
  face.name = 'eye_face_8';
  face.scale.set(0.02, 0.01, 0.02);
  face.rotation.x = Math.PI / 2;
  face.position.set(0, -0.1, 0.1);
  bodyRoot.add(body, face);
  applyEyeMaterial(bodyRoot);
  applyBodyShading(bodyRoot);
  fitHoodVoid(bodyRoot);

  const armRoot = new THREE.Group();
  const arm = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 0.1, 0.4),
    new THREE.MeshStandardMaterial(),
  );
  arm.name = 'bodhi_arm_0';
  const hand = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
  hand.name = 'eye_arm_0_9';
  hand.scale.set(0.02, 0.01, 0.02);
  hand.position.set(0.5, 0, 0.2);
  armRoot.add(arm, hand);
  applyEyeMaterial(armRoot);
  figure.add(bodyRoot, armRoot);
  // Like the game: scaled up and moved after loading.
  figure.scale.setScalar(10);
  figure.position.set(0, 0, -20);
  figure.updateMatrixWorld(true);
  return { figure, face, hand, bodyMaterial: body.material as THREE.Material };
}

function settle(gaze: BodhiGaze, target: THREE.Vector3): void {
  for (let i = 0; i < 600; i++) gaze.update(1 / 60, target);
}

describe('BodhiGaze', () => {
  it('finds the head and the hand eyes', () => {
    const { figure } = rig();
    expect(new BodhiGaze(figure).hasHead).toBe(true);
  });

  it('turns the head to a player off to one side, and keeps the face eye with it', () => {
    const { figure, face, bodyMaterial } = rig();
    const gaze = new BodhiGaze(figure);
    const rest = face.position.clone();
    // 45 degrees to Bodhi's +x side, in front of him.
    settle(gaze, v(20, 0, 0));
    const angles = gaze.headAngles;
    expect(angles.yaw).toBeGreaterThan(40 * DEG);
    expect(angles.yaw).toBeLessThan(75 * DEG + 1e-6);
    expect(bodyUniformsOf(bodyMaterial)?.uHeadAngles.value.x).toBeCloseTo(angles.yaw, 5);
    // The eye moved toward +x with the head.
    expect(face.position.x).toBeGreaterThan(rest.x);
  });

  it('never twists the neck past the limit, however far round the player is', () => {
    const { figure } = rig();
    const gaze = new BodhiGaze(figure);
    settle(gaze, v(0, 0, -40)); // directly behind Bodhi
    expect(Math.abs(gaze.headAngles.yaw)).toBeLessThanOrEqual(GAZE.yawLimitDeg * DEG + 1e-6);
    settle(gaze, v(-30, 0, -22));
    expect(gaze.headAngles.yaw).toBeGreaterThanOrEqual(-GAZE.yawLimitDeg * DEG - 1e-6);
    expect(gaze.headAngles.yaw).toBeLessThan(0);
  });

  it('uses the limit that is set', () => {
    const { figure } = rig();
    const gaze = new BodhiGaze(figure);
    gaze.yawLimitDeg = 30;
    settle(gaze, v(40, 0, -20));
    expect(gaze.headAngles.yaw).toBeCloseTo(30 * DEG, 3);
  });

  it('slides the eye to the edge of its socket when the head is at its limit', () => {
    const { figure, face } = rig();
    const gaze = new BodhiGaze(figure);
    settle(gaze, v(0, 0, -40));
    // The socket's middle is the rest position turned with the head; the eye sits its across-travel off, and a drop below.
    const rest = new THREE.Vector3(0, -0.1, 0.1);
    const pivot = new THREE.Vector3(GAZE.pivot.x, GAZE.pivot.y, GAZE.pivot.z)
      .multiplyScalar(0.5)
      .add(v(0, -0.4, 0));
    const turn = new THREE.Matrix4().makeRotationY(gaze.headAngles.yaw);
    const socket = rest.clone().sub(pivot).applyMatrix4(turn).add(pivot);
    expect(face.position.distanceTo(socket)).toBeCloseTo(
      Math.hypot(GAZE.socketAcross, GAZE.socketDrop),
      2,
    );
  });

  it('keeps the hood void on the socket, in world units', () => {
    const { figure, bodyMaterial } = rig();
    const gaze = new BodhiGaze(figure);
    gaze.update(1 / 60, v(0, 0, 10));
    const uniforms = bodyUniformsOf(bodyMaterial);
    expect(uniforms?.uHoodScale.value).toBeCloseTo(10);
    // The face eye sits at figure (0, -0.1, 0.1): world (0, -1, -19) with the figure scaled and moved.
    expect(uniforms?.uHoodCentre.value.z).toBeLessThan(-15);
    expect(uniforms?.uHoodCentre.value.z).toBeGreaterThan(-25);
  });

  it('moves only the pupil on a hand eye, and the pupil follows the player', () => {
    const { figure, hand } = rig();
    const gaze = new BodhiGaze(figure);
    const before = hand.position.clone();
    const quatBefore = hand.quaternion.clone();
    settle(gaze, v(30, 5, 10));
    expect(hand.position.equals(before)).toBe(true);
    expect(hand.quaternion.equals(quatBefore)).toBe(true);
    const look = eyeUniformsOf(hand.material as THREE.Material)?.uLook.value;
    expect(look).toBeDefined();
    expect(look?.length()).toBeGreaterThan(0.05);
    expect(look?.length()).toBeLessThanOrEqual(GAZE.pupilShift + 1e-6);
  });

  it('returns the head and pupils to rest with no target, or when switched off', () => {
    const { figure, hand } = rig();
    const gaze = new BodhiGaze(figure);
    settle(gaze, v(20, 0, 0));
    expect(Math.abs(gaze.headAngles.yaw)).toBeGreaterThan(0.3);
    for (let i = 0; i < 900; i++) gaze.update(1 / 60, null);
    expect(Math.abs(gaze.headAngles.yaw)).toBeLessThan(0.01);
    settle(gaze, v(20, 0, 0));
    gaze.enabled = false;
    for (let i = 0; i < 900; i++) gaze.update(1 / 60, v(20, 0, 0));
    expect(Math.abs(gaze.headAngles.yaw)).toBeLessThan(0.01);
    expect(eyeUniformsOf(hand.material as THREE.Material)?.uLook.value.length()).toBeLessThan(0.01);
  });
});
