import * as THREE from 'three';
import { loadGltf } from '../core/assets';
import { BACKDROP, ROOM } from './config';

/**
 * The metal backdrop (arena layout): a large relief panel on the back wall behind Bodhi, seen from
 * the entrance as a corona around his arms. It is centred on Bodhi (x = BACKDROP.x), stands
 * `bottom` metres above the floor, and faces into the room.
 */
export interface Backdrop {
  readonly root: THREE.Group;
  /** Re-places it with a new height, lowest edge and turn (radians); the debug panel uses this. */
  place(height: number, bottom: number, yaw: number): void;
  /** Whether the room's fog dims it: off keeps it bright at a distance. */
  setFog(on: boolean): void;
}

/**
 * Scales a model to `height`, turns it by `yaw`, centres it on `x`, raises its lowest edge to
 * `bottom` above the floor, and stands its back against the back wall (z = -ROOM.depth), with
 * `embed` of its depth sunk into the wall. Pure placement: no loading.
 * The model has narrow pegs below its main section (`pegs`, as a share of its height): `bottom`
 * is then the height of the main section's lower edge, so at 0 the pegs sink under the floor and
 * the flat section sits flush with it.
 */
export function placeOnBackWall(
  model: THREE.Object3D,
  pivot: THREE.Object3D,
  options: { height: number; bottom: number; x: number; embed: number; yaw: number; pegs?: number },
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
  // The back (-z side) goes `embed` of the depth past the wall plane.
  const backZ = -ROOM.depth - options.embed * depth;
  const mainBottom = box.min.y + (options.pegs ?? 0) * (box.max.y - box.min.y);
  pivot.position.set(
    options.x - centreX,
    ROOM.floorY + options.bottom - mainBottom,
    backZ - box.min.z,
  );
  pivot.updateMatrixWorld(true);
}

/** Loads and places the backdrop. Resolves null (and the wall stays plain) if the model is missing. */
export async function loadBackdrop(scene: THREE.Scene): Promise<Backdrop | null> {
  try {
    const gltf = await loadGltf(BACKDROP.url);
    const pivot = new THREE.Group();
    pivot.name = 'backdrop';
    pivot.add(gltf.scene);
    const materials = new Set<THREE.MeshStandardMaterial>();
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.receiveShadow = true;
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        if (material instanceof THREE.MeshStandardMaterial) materials.add(material);
      }
    });
    const setFog = (on: boolean): void => {
      for (const material of materials) {
        material.fog = on;
        material.needsUpdate = true;
      }
    };
    const place = (height: number, bottom: number, yaw: number): void =>
      placeOnBackWall(gltf.scene, pivot, {
        height,
        bottom,
        x: BACKDROP.x,
        embed: BACKDROP.embed,
        yaw,
        pegs: BACKDROP.pegs,
      });
    place(BACKDROP.height, BACKDROP.bottom, BACKDROP.yaw);
    setFog(BACKDROP.fog);
    scene.add(pivot);
    return { root: pivot, place, setFog };
  } catch (error) {
    console.warn(`backdrop not found at ${BACKDROP.url}; the back wall stays plain`, error);
    return null;
  }
}
