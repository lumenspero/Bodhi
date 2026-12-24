import * as THREE from 'three';
import { BODHI, LIGHTS, ROOM } from '../game/config';

export interface LightRig {
  readonly group: THREE.Group;
  readonly key: THREE.DirectionalLight;
  readonly rim: THREE.DirectionalLight;
  readonly ambient: THREE.AmbientLight;
}

/** Dim ambient, a cool key light that casts shadows, and a red-orange rim from behind. */
export function createLightRig(shadowMapSize: number): LightRig {
  const group = new THREE.Group();
  group.name = 'lights';

  const ambient = new THREE.AmbientLight(LIGHTS.ambient.colour, LIGHTS.ambient.intensity);

  // The key light aims at Bodhi's centre at the far end, and its shadow box covers Bodhi.
  const centre = new THREE.Vector3(
    BODHI.position.x,
    ROOM.floorY + BODHI.topArmHeight / 2,
    BODHI.position.z,
  );
  const key = new THREE.DirectionalLight(LIGHTS.key.colour, LIGHTS.key.intensity);
  key.position.copy(centre).add(new THREE.Vector3(...LIGHTS.key.position));
  key.castShadow = true;
  key.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  key.shadow.bias = -0.0005;
  const extent = LIGHTS.key.shadowExtent;
  key.shadow.camera.left = -extent;
  key.shadow.camera.right = extent;
  key.shadow.camera.top = extent;
  key.shadow.camera.bottom = -extent;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 60;
  key.target.position.copy(centre);

  const rim = new THREE.DirectionalLight(LIGHTS.rim.colour, LIGHTS.rim.intensity);
  rim.position.set(...LIGHTS.rim.position);

  group.add(ambient, key, key.target, rim);
  return { group, key, rim, ambient };
}
