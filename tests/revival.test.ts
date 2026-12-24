import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ArmGrowth } from '../src/actors/arm-growth';
import { armGrowthAt, revivalAt, revivalTimes } from '../src/fx/revival';
import { MAX_DRIVERS, turnsAt, vortexDriver } from '../src/fx/vortex';
import { REVIVAL, VORTEX } from '../src/game/config';

const at = revivalTimes(REVIVAL);

describe('revival', () => {
  it('starts and ends with Bodhi whole and no paint', () => {
    expect(revivalAt(0, REVIVAL)).toMatchObject({ dissolve: 0, size: 0, flood: 0 });
    const end = revivalAt(at.end, REVIVAL);
    expect(end).toMatchObject({ dissolve: 0, core: 0, age: 1 });
    expect(end.dry).toBeCloseTo(1);
    for (let arm = 0; arm < 5; arm++) {
      expect(armGrowthAt(0, arm, REVIVAL)).toBe(1);
      expect(armGrowthAt(at.end, arm, REVIVAL)).toBe(1);
    }
  });

  it('leaves his seat empty for the pause: gone at its start, no orb until its end', () => {
    expect(at.gather - at.pause).toBeCloseTo(REVIVAL.pause);
    for (const t of [at.pause, at.gather])
      expect(revivalAt(t, REVIVAL)).toMatchObject({ dissolve: 1, size: 0, flood: 0 });
    expect(revivalAt(at.gather + 1, REVIVAL).size).toBeGreaterThan(0.1);
  });

  it('keeps him gone while the orb is up, and puts him together under the burst', () => {
    for (const t of [at.gather, at.swell, at.burst]) expect(revivalAt(t, REVIVAL).dissolve).toBe(1);
    const closed = revivalAt(at.swell, REVIVAL);
    expect(closed.core).toBe(1);
    expect(closed.cover).toBeCloseTo(1);
    expect(closed.size).toBeGreaterThan(0.95);
    expect(revivalAt(at.flood, REVIVAL).dissolve).toBeCloseTo(0);
    // The arms wait until he is whole.
    expect(armGrowthAt(at.burst, 0, REVIVAL)).toBe(0);
  });

  it('grows the arms one after another, from nothing', () => {
    expect(armGrowthAt(at.swell, 0, REVIVAL)).toBe(0);
    const t = at.swell + REVIVAL.swell * REVIVAL.armStart + 0.5;
    expect(armGrowthAt(t, 0, REVIVAL)).toBeGreaterThan(armGrowthAt(t, 4, REVIVAL));
  });

  it('winds up without a jump, and faster and faster until the burst', () => {
    expect(turnsAt(0, 4, 3)).toBe(0);
    expect(turnsAt(4, 4, 3)).toBeCloseTo(8); // from 1 to 3 over 4 s: 2 on average
    expect(turnsAt(5, 4, 3)).toBeCloseTo(11);
  });

  it('spreads the vortices over different planes, some turning the other way', () => {
    const count = MAX_DRIVERS;
    const paces = Array.from({ length: count }, (_, i) =>
      vortexDriver(i, count, VORTEX, 0, new THREE.Vector3()),
    );
    expect(paces.some((p) => p > 0) && paces.some((p) => p < 0)).toBe(true);
    const flat = new THREE.Vector3();
    vortexDriver(3, count, { ...VORTEX, tilt: 0 }, 7, flat);
    expect(flat.y).toBeCloseTo(1);
  });
});

describe('arm growth', () => {
  /** A straight arm along x: hidden from 0 to 2, drawn from 2 to 4, then the palm with its eye. */
  function setup() {
    const root = new THREE.Group();
    let parent: THREE.Object3D = root;
    const bones = Array.from({ length: 5 }, (_, i) => {
      const bone = new THREE.Object3D();
      bone.position.x = i === 0 ? 0 : 1;
      parent.add(bone);
      parent = bone;
      return bone;
    });
    const palm = bones[4] as THREE.Object3D;
    const eye = new THREE.Object3D();
    eye.name = 'eye_arm_1_9';
    palm.add(eye);
    const nexus = { limit: { value: 1 } };
    const body = bones.slice(0, 4).map((bone, i) => ({ bone, sHead: 3 - i }));
    const growth = new ArmGrowth({ root, body, hand: [{ bone: palm, length: 0.2 }], nexus });
    const x = (bone: THREE.Object3D): number => bone.getWorldPosition(new THREE.Vector3()).x;
    root.updateMatrixWorld(true);
    return { root, palm, eye, nexus, growth, x };
  }

  it('finds where the arm leaves his back', () => {
    const { growth } = setup();
    expect(growth.nexus(new THREE.Vector3()).x).toBeCloseTo(2);
  });

  it('draws the arm back along itself, and hides what is still inside', () => {
    const { growth, palm, eye, nexus, x } = setup();
    growth.apply(0.5);
    const back = 0.5 * (1 + 0.52); // half of the drawn arm and the hand
    expect(x(palm)).toBeCloseTo(4 - back);
    expect(nexus.limit.value).toBeCloseTo(1 - back);
    expect(eye.visible).toBe(true);
    growth.apply(0.1);
    expect(eye.visible).toBe(false);
  });

  it('gives the pose back untouched', () => {
    const { root, growth, palm, eye, nexus, x } = setup();
    growth.apply(0);
    expect(root.visible).toBe(false);
    growth.apply(0.3);
    growth.undo();
    root.updateMatrixWorld(true);
    expect(root.visible && eye.visible).toBe(true);
    expect(x(palm)).toBeCloseTo(4);
    expect(nexus.limit.value).toBe(1);
  });
});
