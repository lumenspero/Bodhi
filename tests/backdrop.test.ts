import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { placeOnBackWall } from '../src/game/backdrop';
import { BACKDROP, BODHI, ROOM } from '../src/game/config';

/** A stand-in panel: 1.52 wide, 1.9 tall, 0.13 deep, off-centre like a scanned model. */
function panel(): { model: THREE.Object3D; pivot: THREE.Group } {
  const model = new THREE.Mesh(new THREE.BoxGeometry(1.52, 1.9, 0.13));
  model.geometry.translate(0.76, 0.95, 0.06);
  const pivot = new THREE.Group();
  pivot.add(model);
  return { model, pivot };
}

describe('placeOnBackWall', () => {
  it('scales to the height, raises it to the bottom edge, and centres it on x', () => {
    const { model, pivot } = panel();
    placeOnBackWall(model, pivot, { height: 16, bottom: 2, x: 3, embed: 0, yaw: 0 });
    const box = new THREE.Box3().setFromObject(model);
    expect(box.max.y - box.min.y).toBeCloseTo(16, 5);
    expect(box.min.y).toBeCloseTo(ROOM.floorY + 2, 5);
    expect((box.min.x + box.max.x) / 2).toBeCloseTo(3, 5);
    // Its own proportions hold: 1.52 wide to 1.9 tall.
    expect(box.max.x - box.min.x).toBeCloseTo(16 * (1.52 / 1.9), 4);
  });

  it('stands its back flat against the back wall', () => {
    const { model, pivot } = panel();
    placeOnBackWall(model, pivot, { height: 16, bottom: 0, x: 0, embed: 0, yaw: 0 });
    const box = new THREE.Box3().setFromObject(model);
    expect(box.min.z).toBeCloseTo(-ROOM.depth, 5);
  });

  it('sinks the embed share of its depth into the wall, turned either way', () => {
    for (const yaw of [0, Math.PI]) {
      const { model, pivot } = panel();
      placeOnBackWall(model, pivot, { height: 16, bottom: 0, x: 0, embed: 0.5, yaw });
      const box = new THREE.Box3().setFromObject(model);
      const depth = box.max.z - box.min.z;
      expect(-ROOM.depth - box.min.z).toBeCloseTo(depth * 0.5, 5);
    }
  });

  it('can be placed again with new settings', () => {
    const { model, pivot } = panel();
    placeOnBackWall(model, pivot, { height: 16, bottom: 0, x: 0, embed: 0, yaw: 0 });
    placeOnBackWall(model, pivot, { height: 12, bottom: 1, x: 0, embed: 0, yaw: Math.PI });
    const box = new THREE.Box3().setFromObject(model);
    expect(box.max.y - box.min.y).toBeCloseTo(12, 5);
    expect(box.min.z).toBeCloseTo(-ROOM.depth, 5);
  });
});

describe('placeOnBackWall with pegs', () => {
  it('sinks the pegs under the floor so the main section starts at the floor', () => {
    const { model, pivot } = panel();
    placeOnBackWall(model, pivot, { height: 16, bottom: 0, x: 0, embed: 0, yaw: 0, pegs: 0.1085 });
    const box = new THREE.Box3().setFromObject(model);
    // The whole model is still 16 m tall; its bottom 10.85% (the pegs) is below the floor.
    expect(box.max.y - box.min.y).toBeCloseTo(16, 5);
    expect(box.min.y).toBeCloseTo(ROOM.floorY - 16 * 0.1085, 5);
    expect(box.max.y).toBeCloseTo(ROOM.floorY + 16 * (1 - 0.1085), 5);
  });

  it('lifts the main section by `bottom`, pegs still below it', () => {
    const { model, pivot } = panel();
    placeOnBackWall(model, pivot, { height: 16, bottom: 3, x: 0, embed: 0, yaw: 0, pegs: 0.1085 });
    const box = new THREE.Box3().setFromObject(model);
    expect(box.min.y).toBeCloseTo(ROOM.floorY + 3 - 16 * 0.1085, 5);
  });
});

describe('BACKDROP config', () => {
  it("puts the inside of the arch at the tip of Bodhi's top hand", () => {
    const rimHeight = BACKDROP.bottom + BACKDROP.height * (BACKDROP.rim - BACKDROP.pegs);
    expect(Math.abs(rimHeight - BODHI.topArmHeight)).toBeLessThan(0.1);
  });

  it('is larger than Bodhi and fits in the room', () => {
    // The visible panel (above the pegs) is taller than Bodhi, as a corona must be.
    expect(BACKDROP.height * (1 - BACKDROP.pegs)).toBeGreaterThan(BODHI.topArmHeight);
    expect(BACKDROP.bottom + BACKDROP.height * (1 - BACKDROP.pegs)).toBeLessThanOrEqual(
      ROOM.wallHeight,
    );
    expect(BACKDROP.pegs).toBeGreaterThan(0);
    expect(BACKDROP.pegs).toBeLessThan(0.3);
  });
});
