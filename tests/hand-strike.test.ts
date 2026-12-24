import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { BodhiArmRig } from '../src/actors/bodhi-arm-rig';
import { HandStrike } from '../src/game/hand-strike';

/** An arm with one hand capsule that the test places, in a figure five times life size. */
function fakeArm(): { rig: BodhiArmRig; hand: { x: number; y: number }; act: (t: number) => void } {
  const hand = { x: 0, y: 1 };
  const state = { actionName: null as string | null, actionProgress: -1 };
  const measureFrame = new THREE.Group();
  measureFrame.scale.setScalar(5);
  measureFrame.updateMatrixWorld(true);
  const rig = Object.assign(state, {
    measureFrame,
    refreshMeasure: () => undefined,
    toMeasure: (v: THREE.Vector3) => v.divideScalar(5),
    updateCapsules: () => [
      {
        a: new THREE.Vector3(hand.x / 5, hand.y / 5, 0),
        b: new THREE.Vector3(hand.x / 5, hand.y / 5, 0.1),
        radius: 0.06, // 0.3 m
      },
    ],
  }) as unknown as BodhiArmRig;
  return {
    rig,
    hand,
    act: (t) => {
      state.actionName = t >= 0 ? 'swipe' : null;
      state.actionProgress = t;
    },
  };
}

const player = new THREE.Vector3(0, 0, 0);

describe('hand strike', () => {
  it('hits only during its action, within reach', () => {
    const { rig, hand, act } = fakeArm();
    const strike = new HandStrike(rig, 'swipe');
    expect(strike.hits(player)).toBe(false); // touching, but idle
    act(1);
    expect(strike.hits(player)).toBe(true);
    hand.x = 3;
    act(-1);
    strike.hits(player);
    act(1);
    expect(strike.hits(player)).toBe(false);
    act(-1);
    strike.hits(player);
    act(1);
    hand.x = 0;
    hand.y = 4; // over his head
    expect(strike.hits(player)).toBe(false);
  });

  it('catches a hand that passes right through between two frames', () => {
    const { rig, hand, act } = fakeArm();
    const strike = new HandStrike(rig, 'swipe');
    act(1);
    hand.x = -1;
    expect(strike.hits(player)).toBe(false);
    hand.x = 1;
    expect(strike.hits(player)).toBe(true);
  });

  it('is harmless once past its time', () => {
    const { rig, act } = fakeArm();
    const strike = new HandStrike(rig, 'swipe', 2);
    act(2.1);
    expect(strike.hits(player)).toBe(false);
  });
});
