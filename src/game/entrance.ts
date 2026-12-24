import * as THREE from 'three';
import { loadGltf } from '../core/assets';
import { ENTRANCE, ROOM } from './config';

/**
 * The entrance (arena layout): loads the gate model and stands it on the front wall, opposite
 * Bodhi, facing into the room, part of its depth sunk into the wall (the wall hides that part).
 */
export interface Entrance {
  readonly root: THREE.Group;
  /** Re-places it with a new embed (0 to 1) and turn (radians); the debug panel uses this. */
  place(embed: number, yaw: number): void;
}

/**
 * Scales a model to `height`, turns it by `yaw`, and stands it on the floor against the front
 * wall (z = ROOM.depth) with `embed` of its depth behind the wall. Pure placement: no loading.
 */
export function placeOnFrontWall(
  model: THREE.Object3D,
  pivot: THREE.Object3D,
  options: { height: number; x: number; embed: number; yaw: number },
): void {
  model.position.set(0, 0, 0);
  model.rotation.set(0, 0, 0);
  model.scale.setScalar(1);
  pivot.position.set(0, 0, 0);
  pivot.rotation.set(0, options.yaw, 0);
  pivot.scale.setScalar(1);
  pivot.updateMatrixWorld(true);
  const raw = new THREE.Box3().setFromObject(model);
  const scale = options.height / Math.max(1e-3, raw.max.y - raw.min.y);
  pivot.scale.setScalar(scale);
  pivot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const depth = box.max.z - box.min.z;
  const centreX = (box.min.x + box.max.x) / 2;
  // The back (+z side) goes `embed` of the depth past the wall plane.
  const backZ = ROOM.depth + options.embed * depth;
  pivot.position.set(options.x - centreX, ROOM.floorY - box.min.y, backZ - box.max.z);
  pivot.updateMatrixWorld(true);
}

/** Loads and places the entrance. Resolves null (and the room stays as it is) if the model is missing. */
export async function loadEntrance(scene: THREE.Scene): Promise<Entrance | null> {
  try {
    const gltf = await loadGltf(ENTRANCE.url);
    const pivot = new THREE.Group();
    pivot.name = 'entrance';
    pivot.add(gltf.scene);
    gltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.receiveShadow = true;
    });
    const place = (embed: number, yaw: number): void =>
      placeOnFrontWall(gltf.scene, pivot, { height: ENTRANCE.height, x: ENTRANCE.x, embed, yaw });
    place(ENTRANCE.embed, ENTRANCE.yaw);
    scene.add(pivot);
    return { root: pivot, place };
  } catch (error) {
    console.warn(`entrance not found at ${ENTRANCE.url}; the front wall stays plain`, error);
    return null;
  }
}
