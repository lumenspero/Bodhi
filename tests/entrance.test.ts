import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ROOM } from '../src/game/config';
import { placeOnFrontWall } from '../src/game/entrance';

/** A stand-in gate: 1.31 wide, 1 tall, 0.39 deep, off-centre like a scanned model. */
function gate(): { model: THREE.Object3D; pivot: THREE.Group } {
  const model = new THREE.Mesh(new THREE.BoxGeometry(1.31, 1, 0.39));
  model.geometry.translate(0.4, 0.7, -0.2);
  const pivot = new THREE.Group();
  pivot.add(model);
  return { model, pivot };
}

describe('placeOnFrontWall', () => {
  it('scales to the height and stands on the floor, centred on x', () => {
    const { model, pivot } = gate();
    placeOnFrontWall(model, pivot, { height: 10, x: 0, embed: 0.5, yaw: Math.PI });
    const box = new THREE.Box3().setFromObject(model);
    expect(box.max.y - box.min.y).toBeCloseTo(10, 5);
    expect(box.min.y).toBeCloseTo(ROOM.floorY, 5);
    expect((box.min.x + box.max.x) / 2).toBeCloseTo(0, 5);
  });

  it('sinks the embed share of its depth past the front wall', () => {
    const { model, pivot } = gate();
    placeOnFrontWall(model, pivot, { height: 10, x: 0, embed: 0.5, yaw: Math.PI });
    const box = new THREE.Box3().setFromObject(model);
    const depth = box.max.z - box.min.z;
    expect(box.max.z - ROOM.depth).toBeCloseTo(depth * 0.5, 5);
    expect(ROOM.depth - box.min.z).toBeCloseTo(depth * 0.5, 5);
  });

  it('can be placed again with a new embed', () => {
    const { model, pivot } = gate();
    placeOnFrontWall(model, pivot, { height: 10, x: 0, embed: 0.5, yaw: Math.PI });
    placeOnFrontWall(model, pivot, { height: 10, x: 0, embed: 0, yaw: Math.PI });
    const box = new THREE.Box3().setFromObject(model);
    expect(box.max.z).toBeCloseTo(ROOM.depth, 5);
  });
});
