import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { BodhiArmRig } from '../src/actors/bodhi-arm-rig';
import { BodhiTargets } from '../src/game/bodhi-targets';
import { BODHI_COMBAT, ENCOUNTER, FACE_GUARD } from '../src/game/config';
import { applyDissolve, dissolveOf } from '../src/fx/dissolve';

/** An eye: a unit sphere scaled to 0.1 m, named like Bodhi's. */
function eye(name: string, x: number, y: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1), new THREE.MeshStandardMaterial());
  mesh.name = name;
  mesh.position.set(x, y, 0);
  mesh.scale.setScalar(0.1);
  return mesh;
}

function setup(): {
  targets: BodhiTargets;
  flashes: string[];
  arm: THREE.Group;
  body: THREE.Group;
} {
  const body = new THREE.Group();
  body.add(eye('eye_face_8', 0, 5));
  applyDissolve(body);
  const arm = new THREE.Group();
  arm.add(eye('eye_arm_0_9', 3, 4));
  applyDissolve(arm);
  const rig = { arm: 0, root: arm } as unknown as BodhiArmRig;
  const flashes: string[] = [];
  const targets = new BodhiTargets(body, [rig], (name) => flashes.push(name));
  return { targets, flashes, arm, body };
}

/** Fires an arrow along -z through (x, y). */
function shoot(targets: BodhiTargets, x: number, y: number): boolean {
  const hit = targets.probeArrow(new THREE.Vector3(x, y, 5), new THREE.Vector3(x, y, -5));
  hit?.apply();
  return hit !== null;
}

describe('BodhiTargets', () => {
  it('flashes the eye it hits and misses beside it', () => {
    const { targets, flashes } = setup();
    expect(shoot(targets, 3, 4)).toBe(true);
    expect(flashes).toEqual(['eye_arm_0_9']);
    expect(shoot(targets, 3.5, 4)).toBe(false);
  });

  it('in Endless he is away after the last hit, until he is brought back', () => {
    const { targets } = setup();
    let fell = 0;
    targets.onDefeated(() => (fell += 1));
    targets.revives = true;
    for (let i = 0; i < BODHI_COMBAT.handHp; i++) shoot(targets, 3, 4);
    targets.update(BODHI_COMBAT.dissolveSeconds / 2);
    for (let i = 0; i < BODHI_COMBAT.bodhiHp; i++) shoot(targets, 0, 5);
    expect(fell).toBe(1);
    expect(targets.dissolved(0)).toBeCloseTo(0.5);
    expect(shoot(targets, 0, 5)).toBe(false);
    expect(targets.armAlive(0)).toBe(false);
    targets.update(ENCOUNTER.regrowSeconds * 2);
    expect(targets.armAlive(0)).toBe(false);
    targets.restore();
    expect(targets.bodhiHp).toBe(BODHI_COMBAT.bodhiHp);
    expect(targets.armAlive(0)).toBe(true);
    expect(shoot(targets, 0, 5)).toBe(true);
  });

  it('falls on demand as from the last hit, once', () => {
    const { targets } = setup();
    let fell = 0;
    targets.onDefeated(() => (fell += 1));
    targets.defeat();
    targets.defeat();
    expect(fell).toBe(1);
    expect(targets.bodhiHp).toBe(0);
  });

  it('destroys a hand after handHp hits, then dissolves it and stops taking hits', () => {
    const { targets, arm } = setup();
    const destroyed: number[] = [];
    targets.onHandDestroyed((a) => destroyed.push(a));
    for (let i = 0; i < BODHI_COMBAT.handHp; i++) expect(shoot(targets, 3, 4)).toBe(true);
    expect(destroyed).toEqual([0]);
    expect(targets.handHp[0]).toBe(0);
    expect(shoot(targets, 3, 4)).toBe(false);
    targets.update(BODHI_COMBAT.dissolveSeconds);
    expect(dissolveOf(arm)?.uDissolve.value).toBe(1);
  });

  it('defeats Bodhi after bodhiHp face hits and dissolves everything; restore undoes it', () => {
    const { targets, arm, body } = setup();
    let defeated = 0;
    targets.onDefeated(() => (defeated += 1));
    for (let i = 0; i < BODHI_COMBAT.bodhiHp; i++) shoot(targets, 0, 5);
    expect(defeated).toBe(1);
    expect(targets.bodhiHp).toBe(0);
    expect(shoot(targets, 3, 4)).toBe(false);
    targets.update(BODHI_COMBAT.dissolveSeconds / 2);
    expect(dissolveOf(body)?.uDissolve.value).toBeCloseTo(0.5);
    expect(dissolveOf(arm)?.uDissolve.value).toBeCloseTo(0.5);
    targets.restore();
    expect(dissolveOf(body)?.uDissolve.value).toBe(0);
    expect(targets.bodhiHp).toBe(BODHI_COMBAT.bodhiHp);
    expect(shoot(targets, 0, 5)).toBe(true);
  });

  it('aims at the depth of an eye the reticle passes near', () => {
    const { targets } = setup();
    const reach = targets.aimReach(new THREE.Vector3(3.5, 4, 10), new THREE.Vector3(0, 0, -1), 80);
    expect(reach).toBeCloseTo(10);
  });
});

describe('protected eyes', () => {
  it('stops arrows at a protected eye without harm, and hurts only the open one', () => {
    const { targets, flashes } = setup();
    const landed: boolean[] = [];
    targets.onLanded((_eye, destroyed) => landed.push(destroyed));
    targets.guarded = true;
    expect(targets.openNames).toEqual([]);
    expect(shoot(targets, 3, 4)).toBe(true);
    expect(shoot(targets, 0, 5)).toBe(true);
    expect([flashes.length, targets.handHp[0], targets.bodhiHp]).toEqual([0, 3, 5]);
    targets.open = [0];
    expect(targets.openNames).toEqual(['eye_arm_0_9']);
    shoot(targets, 3, 4);
    shoot(targets, 0, 5);
    expect([targets.handHp[0], targets.bodhiHp]).toEqual([2, 5]);
    targets.open = ['face'];
    shoot(targets, 0, 5);
    expect(targets.bodhiHp).toBe(4);
    expect(landed).toEqual([false, false]);
  });

  it('grows a destroyed arm back whole', () => {
    const { targets, arm } = setup();
    for (let i = 0; i < BODHI_COMBAT.handHp; i++) shoot(targets, 3, 4);
    targets.update(BODHI_COMBAT.dissolveSeconds);
    targets.update(ENCOUNTER.regrowSeconds - BODHI_COMBAT.dissolveSeconds - 1);
    expect(targets.armAlive(0)).toBe(false);
    targets.update(1.1);
    for (let t = 0; t < BODHI_COMBAT.dissolveSeconds; t += 0.1) targets.update(0.1);
    expect(targets.armAlive(0)).toBe(true);
    expect(targets.handHp[0]).toBe(BODHI_COMBAT.handHp);
    expect(dissolveOf(arm)?.uDissolve.value).toBe(0);
  });
});

describe('the hand at his face', () => {
  /** The face with a palm a metre in front of it, 0.3 m thick. */
  function guarded(): { targets: BodhiTargets; blocked: number[] } {
    const body = new THREE.Group();
    body.add(eye('eye_face_8', 0, 5));
    const capsule = {
      a: new THREE.Vector3(-0.2, 5, 1),
      b: new THREE.Vector3(0.2, 5, 1),
      radius: 0.15,
    };
    const rig = {
      arm: 1,
      root: new THREE.Group(),
      hand: [{ capsule }],
      measureFrame: null,
      refreshMeasure: () => undefined,
      toMeasure: (v: THREE.Vector3) => v,
    } as unknown as BodhiArmRig;
    const targets = new BodhiTargets(body, [rig], () => undefined);
    const blocked: number[] = [];
    targets.onBlocked((arm) => blocked.push(arm));
    targets.guarded = true;
    targets.shield = 1;
    return { targets, blocked };
  }

  it('stops the arrow at the hand, harmlessly', () => {
    const { targets, blocked } = guarded();
    const hit = targets.probeArrow(new THREE.Vector3(0, 5, 5), new THREE.Vector3(0, 5, -5));
    // The hand's near side, with the shield's margin, is at z = 1.15 + shield.
    expect(hit?.t).toBeCloseTo((5 - 1.15 - FACE_GUARD.shield) / 10, 2);
    hit?.apply();
    expect(blocked).toEqual([1]);
    expect(targets.bodhiHp).toBe(BODHI_COMBAT.bodhiHp);
  });

  it('leaves the face to be hit once the hand is gone', () => {
    const { targets, blocked } = guarded();
    targets.shield = null;
    targets.open = ['face'];
    shoot(targets, 0, 5);
    expect(blocked).toEqual([]);
    expect(targets.bodhiHp).toBe(BODHI_COMBAT.bodhiHp - 1);
  });

  it('knows when the reticle is on the face', () => {
    const { targets } = guarded();
    const ahead = new THREE.Vector3(0, 0, -1);
    expect(targets.nearFace(new THREE.Vector3(1, 5, 10), ahead, 1.4)).toBe(true);
    expect(targets.nearFace(new THREE.Vector3(2, 5, 10), ahead, 1.4)).toBe(false);
    expect(targets.nearFace(new THREE.Vector3(0, 5, -10), ahead, 1.4)).toBe(false); // behind
  });
});
