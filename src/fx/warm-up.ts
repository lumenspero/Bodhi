import * as THREE from 'three';

/** Height the warm-up objects are drawn at: far under the floor, out of every camera's view. */
const WARM_UP_Y = -500;

/**
 * Draws `objects` once, out of sight, so their shaders compile and their geometry and images upload
 * while the game loads and not in the middle of play. Give it copies of what will be shown later,
 * sharing the real geometry and images.
 *
 * three drops a shader when the last material using it is disposed, so for anything made per use
 * and disposed after (pawns, sludge), the objects here must keep a material of their own. They stay
 * in the scene, hidden, and are never disposed.
 */
export function warmUp(scene: THREE.Scene, objects: readonly THREE.Object3D[]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'warm_up';
  group.position.y = WARM_UP_Y;
  group.add(...objects);
  group.traverse((obj) => {
    obj.visible = true;
    obj.frustumCulled = false; // it must be drawn, though no camera sees it
    obj.onAfterRender = () => {
      obj.visible = false;
    };
  });
  scene.add(group);
  return group;
}
