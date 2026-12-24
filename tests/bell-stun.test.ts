import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Shudder } from '../src/actors/shudder';
import { Swing } from '../src/game/bell';
import { BellStun } from '../src/game/bell-stun';
import { BELLS, BELL_STUN } from '../src/game/config';

const STEP = 1 / 60;
const run = (stun: BellStun, seconds: number): void => {
  for (let i = 0; i < Math.round(seconds / STEP); i++) stun.update(STEP);
};

describe('bell stun', () => {
  it('stops, holds and lets go', () => {
    const stun = new BellStun();
    expect([stun.pace, stun.tremor, stun.active]).toEqual([1, 0, false]);
    stun.ring();
    run(stun, BELL_STUN.stopSeconds + 0.05);
    expect(stun.pace).toBe(0);
    expect(stun.tremor).toBeGreaterThan(0.5);
    run(stun, BELL_STUN.holdSeconds - BELL_STUN.stopSeconds - 0.15);
    expect(stun.pace).toBe(0);
    run(stun, 0.1 + BELL_STUN.wakeSeconds + 0.1);
    expect([stun.pace, stun.tremor, stun.active]).toEqual([1, 0, false]);
  });

  it('starts again in full on a second ring, without speeding up in between', () => {
    const stun = new BellStun();
    stun.ring();
    run(stun, BELL_STUN.holdSeconds - 0.1);
    stun.ring();
    run(stun, BELL_STUN.holdSeconds - 0.1);
    expect(stun.pace).toBe(0);
  });

  it('jolts without lasting longer, and only while stunned', () => {
    const stun = new BellStun();
    stun.jolt();
    expect(stun.tremor).toBe(0);
    stun.ring();
    run(stun, 2.5);
    const before = stun.tremor;
    stun.jolt();
    expect(stun.tremor).toBeGreaterThan(before * 2);
    run(stun, BELL_STUN.holdSeconds - 2.5 + BELL_STUN.wakeSeconds + 0.1);
    expect(stun.active).toBe(false);
  });
});

describe('bell cooldown', () => {
  it('lasts as long as the swing is seen, several seconds', () => {
    const swing = new Swing({
      length: 6,
      damping: BELLS.swing.damping,
      maxAngle: BELLS.swing.maxAngle,
    });
    expect(swing.amplitude).toBe(0);
    swing.kick(0.33, 0);
    expect(swing.amplitude).toBeGreaterThan(BELLS.settledAngle);
    let seconds = 0;
    while (swing.amplitude >= BELLS.settledAngle && seconds < 60) {
      swing.step(STEP);
      seconds += STEP;
    }
    expect(seconds).toBeGreaterThan(BELL_STUN.holdSeconds + BELL_STUN.wakeSeconds);
    expect(seconds).toBeLessThan(12);
  });
});

describe('shudder', () => {
  it('shakes the bones and puts them back exactly', () => {
    const bone = new THREE.Bone();
    bone.quaternion.setFromEuler(new THREE.Euler(0.3, 0.2, -0.5));
    const pose = bone.quaternion.toArray();
    const shudder = new Shudder([{ bone, angle: 0.1 }]);
    for (let i = 0; i < 100; i++) {
      shudder.apply(1, i * STEP);
      expect(bone.quaternion.angleTo(new THREE.Quaternion(...pose))).toBeLessThan(0.15);
      expect(shudder.undo()).toBe(true);
      expect(bone.quaternion.toArray()).toEqual(pose);
    }
    expect(shudder.undo()).toBe(false);
  });
});
