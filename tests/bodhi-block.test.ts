import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BlockDriver, BLOCK_TIMING, type BlockManifest } from '../src/actors/bodhi-block';
import type { BodhiArmRig } from '../src/actors/bodhi-arm-rig';

const SPEC: BlockManifest = {
  centre: [0, 0],
  game_scale: 5,
  yaws: [-50, 0, 50],
  dists: [10, 40],
  centre_aim: [0, 10],
  clips: { rise: 'block_rise', aim: 'block_aim', return: 'block_return' },
};

function setup(): { driver: BlockDriver; rig: { actionProgress: number } } {
  const root = new THREE.Group();
  const clip = (name: string, seconds: number): THREE.AnimationClip =>
    new THREE.AnimationClip(name, seconds, [
      new THREE.NumberKeyframeTrack('.position[x]', [0, seconds], [0, 1]),
    ]);
  const clips = new Map([
    ['block_rise', clip('block_rise', 0.5)],
    ['block_aim', clip('block_aim', 1)],
    ['block_return', clip('block_return', 1)],
  ]);
  const rig = {
    arm: 1,
    root,
    mixer: new THREE.AnimationMixer(root),
    actionProgress: 0,
    clip: (name: string) => clips.get(name),
    manifest: {
      fps: 24,
      nexus_limit: 0.5,
      clips: {
        block_rise: { frames: 2, fps: 2, loop: false },
        block_return: { frames: 2, fps: 2, loop: false },
      },
      block_rise_nexus_limit: [0.5, 1],
      block_aim_nexus_limit: [1, 1, 1, 2, 2, 2],
      block_return_nexus_limit: [1, 0.5],
    },
  };
  return { driver: new BlockDriver(rig as unknown as BodhiArmRig, SPEC), rig };
}

describe('block driver', () => {
  it('turns to where the player stands', () => {
    const { driver } = setup();
    driver.aimAt(new THREE.Vector3(2, 0, 2), 100);
    expect(driver.yaw).toBeCloseTo(45);
    expect(driver.dist).toBeCloseTo(Math.hypot(2, 2) * 5);
  });

  it('feeds the arm out by the pose it holds, and back in on the return', () => {
    const { driver } = setup();
    driver.start();
    expect(driver.apply(0, 1)).toBeCloseTo(0.5);
    driver.dist = 10;
    expect(driver.apply(1, 1)).toBeCloseTo(1);
    driver.dist = 40;
    expect(driver.apply(1, 1)).toBeCloseTo(2);
    expect(driver.apply(driver.duration, 1)).toBeCloseTo(0.5, 1);
  });

  it('stays up while held, and goes back from the moment it is let go', () => {
    const { driver, rig } = setup();
    driver.start();
    expect(driver.duration).toBeCloseTo(0.5 + BLOCK_TIMING.up + BLOCK_TIMING.blend + 1);
    driver.hold = true;
    expect(driver.duration).toBe(Infinity);
    expect(driver.coversAt(20)).toBe(true);
    rig.actionProgress = 20;
    driver.hold = false;
    expect(driver.duration).toBeCloseTo(20 + BLOCK_TIMING.blend + 1);
    expect(driver.coversAt(20.1)).toBe(true);
    expect(driver.coversAt(21)).toBe(false);
  });

  it('does not come back up once it has started down', () => {
    const { driver, rig } = setup();
    driver.start();
    driver.hold = true;
    rig.actionProgress = 3;
    driver.hold = false;
    rig.actionProgress = 3.1;
    driver.hold = true;
    expect(driver.hold).toBe(false);
  });
});
