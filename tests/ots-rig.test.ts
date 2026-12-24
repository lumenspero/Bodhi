import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { OTS_CAMERA } from '../src/game/config';
import { OtsRig, smoothDamp } from '../src/camera/ots-rig';

const FRAME = 1 / 60;
const player = { root: new THREE.Vector3(0, 0, 0), yaw: 0 };

function run(rig: OtsRig, seconds: number): void {
  for (let t = 0; t < seconds; t += FRAME) rig.update(FRAME, player);
}

describe('smoothDamp', () => {
  it('returns the current value when dt is zero', () => {
    expect(smoothDamp(2, 5, 0.3, 0.25, 0).value).toBe(2);
  });

  it('converges on the target without overshooting', () => {
    let state = { value: 0, velocity: 0 };
    let peak = 0;
    for (let t = 0; t < 3; t += FRAME) {
      state = smoothDamp(state.value, 1, state.velocity, 0.25, FRAME);
      peak = Math.max(peak, state.value);
    }
    expect(Math.abs(state.value - 1)).toBeLessThan(0.01);
    expect(peak).toBeLessThanOrEqual(1 + 1e-9);
  });
});

describe('OtsRig', () => {
  it('follow sits behind the player and over the right shoulder', () => {
    const rig = new OtsRig(player);
    rig.snap(player);
    // At yaw 0 the player faces +Z, so behind is -Z and the player's right is -X.
    expect(rig.position.z).toBeLessThan(0);
    expect(rig.position.x).toBeLessThan(0);
    expect(rig.position.y).toBeCloseTo(OTS_CAMERA.follow.height);
  });

  it('aim is closer and narrower than follow', () => {
    const rig = new OtsRig(player);
    rig.snap(player);
    const followDistance = Math.hypot(rig.position.x, rig.position.z);
    expect(rig.fov).toBe(OTS_CAMERA.follow.fov);

    rig.setState('ots_aim');
    run(rig, 3);
    const aimDistance = Math.hypot(rig.position.x, rig.position.z);
    expect(aimDistance).toBeLessThan(followDistance);
    expect(rig.fov).toBeCloseTo(OTS_CAMERA.aim.fov, 1);
  });

  it('aim looks at the reticle point when one is given', () => {
    const rig = new OtsRig(player);
    rig.setState('ots_aim');
    const aimPoint = new THREE.Vector3(1, 1.5, 8);
    rig.snap({ ...player, aimPoint });
    expect(rig.lookAt.x).toBeCloseTo(aimPoint.x);
    expect(rig.lookAt.y).toBeCloseTo(aimPoint.y);
    expect(rig.lookAt.z).toBeCloseTo(aimPoint.z);
  });

  it('follows the player as they move', () => {
    const rig = new OtsRig(player);
    rig.snap(player);
    const moved = { root: new THREE.Vector3(4, 0, 6), yaw: 0 };
    for (let t = 0; t < 3; t += FRAME) rig.update(FRAME, moved);
    expect(rig.position.x).toBeCloseTo(4 - OTS_CAMERA.follow.shoulder, 1);
    expect(rig.position.z).toBeCloseTo(6 - OTS_CAMERA.follow.back, 1);
  });

  it('does not move when dt is zero', () => {
    const rig = new OtsRig(player);
    rig.snap(player);
    rig.setState('ots_aim');
    const before = { ...rig.position };
    rig.update(0, player);
    expect(rig.position).toEqual(before);
  });
});
