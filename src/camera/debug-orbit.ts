import type * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CAMERA } from '../game/config';

export interface DebugOrbit {
  readonly controls: OrbitControls;
  update(): void;
  dispose(): void;
}

/** Mouse and touch orbit around the figure for inspection. Replaced by the camera rig in M4.2. */
export function createDebugOrbit(camera: THREE.PerspectiveCamera, dom: HTMLElement): DebugOrbit {
  const controls = new OrbitControls(camera, dom);
  controls.target.set(...CAMERA.debugTarget);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = CAMERA.debugMinDistance;
  controls.maxDistance = CAMERA.debugMaxDistance;
  controls.update();
  return {
    controls,
    update: () => controls.update(),
    dispose: () => controls.dispose(),
  };
}
