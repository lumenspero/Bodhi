import * as THREE from 'three';
import { assetUrl } from '../core/asset-url';
import {
  FLOOR_TEXTURE,
  FLOOR_VARIETY,
  MOSS_LAYER,
  ROOM,
  SCAN_ANISOTROPY,
  WALL_ACCENT,
  WALL_TEXTURE,
  WALL_VARIETY,
  type SurfaceScan,
} from './config';
import { applySurfaceVariety, setMossMaps, varietyOf } from '../fx/surface-variety';

/** How many times each scan repeats: the floor over its 54 m square, the walls over 54 x 18 m. */
const FLOOR_REPEAT = {
  x: (ROOM.halfWidth * 2) / FLOOR_TEXTURE.tileMetres,
  y: (ROOM.depth * 2) / FLOOR_TEXTURE.tileMetres,
};
// All four walls are 54 m wide (halfWidth and depth are both 27), so one repeat fits all.
const WALL_REPEAT = {
  x: (ROOM.halfWidth * 2) / WALL_TEXTURE.tileMetres,
  y: ROOM.wallHeight / WALL_TEXTURE.tileMetres,
};

/** Dark floor and four walls around the arena. Shadows fall on the floor and walls. */
export function createRoom(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'room';

  const floorMaterial = new THREE.MeshStandardMaterial({
    color: ROOM.floorColour,
    roughness: 0.95,
    metalness: 0,
  });
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.halfWidth * 2, ROOM.depth * 2),
    floorMaterial,
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = ROOM.floorY;
  floor.receiveShadow = true;
  floor.name = 'floor';
  const room = {
    floorY: ROOM.floorY,
    wallHeight: ROOM.wallHeight,
    roomHalf: { x: ROOM.halfWidth, z: ROOM.depth },
    mossTileMetres: MOSS_LAYER.tileMetres,
    mossTint: MOSS_LAYER.tint,
  };
  applySurfaceVariety(floorMaterial, FLOOR_VARIETY, {
    ...room,
    repeat: FLOOR_REPEAT,
    scanTileMetres: FLOOR_TEXTURE.tileMetres,
  });

  const wallMaterial = new THREE.MeshStandardMaterial({
    color: ROOM.wallColour,
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  applySurfaceVariety(wallMaterial, WALL_VARIETY, {
    ...room,
    repeat: WALL_REPEAT,
    scanTileMetres: WALL_TEXTURE.tileMetres,
  });
  const wallGeometry = new THREE.PlaneGeometry(ROOM.depth * 2, ROOM.wallHeight);

  const back = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.halfWidth * 2, ROOM.wallHeight),
    wallMaterial,
  );
  back.position.set(0, ROOM.floorY + ROOM.wallHeight / 2, -ROOM.depth);
  back.receiveShadow = true;
  back.name = 'wall_back';

  const left = new THREE.Mesh(wallGeometry, wallMaterial);
  left.rotation.y = Math.PI / 2;
  left.position.set(-ROOM.halfWidth, ROOM.floorY + ROOM.wallHeight / 2, 0);
  left.receiveShadow = true;
  left.name = 'wall_left';

  // Every wall faces into the room, so the scan reads the right way round on each.
  const right = left.clone();
  right.position.x = ROOM.halfWidth;
  right.rotation.y = -Math.PI / 2;
  right.name = 'wall_right';

  // Front wall behind the player's start, so the free cam sees a closed room.
  const front = back.clone();
  front.position.z = ROOM.depth;
  front.rotation.y = Math.PI;
  front.name = 'wall_front';

  group.add(floor, back, front, left, right, createWallAccents());
  return group;
}

/** Positions along a wall `half` metres either side of centre: every `spacing`, clear of the corners. */
export function accentPositions(half: number, spacing: number, size: number): number[] {
  const out: number[] = [];
  const reach = Math.floor((half - size / 2) / spacing);
  // `+ 0` turns -0 (from i = -0 when reach is 0) into 0.
  for (let i = -reach; i <= reach; i++) out.push(i * spacing + 0);
  return out;
}

/**
 * The accent panels: one every `spacing` metres along each wall, centred `height` metres above
 * the floor and `inset` off the wall so they do not flicker against it. They share one material.
 */
function createWallAccents(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'wall_accents';
  const { size, spacing, height, inset } = WALL_ACCENT;
  const material = new THREE.MeshStandardMaterial({
    color: ROOM.wallColour,
    roughness: 1,
    metalness: 0,
  });
  const geometry = new THREE.PlaneGeometry(size, size);
  const y = ROOM.floorY + height;
  const place = (x: number, z: number, yaw: number): void => {
    const panel = new THREE.Mesh(geometry, material);
    panel.position.set(x, y, z);
    panel.rotation.y = yaw;
    panel.receiveShadow = true;
    panel.name = 'wall_accent';
    group.add(panel);
  };
  for (const s of accentPositions(ROOM.halfWidth, spacing, size)) {
    place(s, -ROOM.depth + inset, 0);
    place(s, ROOM.depth - inset, Math.PI);
  }
  for (const s of accentPositions(ROOM.depth, spacing, size)) {
    place(-ROOM.halfWidth + inset, s, Math.PI / 2);
    place(ROOM.halfWidth - inset, s, -Math.PI / 2);
  }
  return group;
}

/**
 * Loads a surface scan onto a material: colour, normal, roughness and AO, repeated `repeat`
 * times across the mesh's UVs. Resolves true once applied; if a map fails to load, the material
 * is left as it was and it resolves false, so the game still runs without the textures.
 */
export async function applyScan(
  material: THREE.MeshStandardMaterial,
  scan: SurfaceScan,
  repeat: { x: number; y: number },
  renderer: THREE.WebGLRenderer,
): Promise<boolean> {
  const loader = new THREE.TextureLoader();
  const { dir, maps } = scan;
  try {
    const [basecolor, normal, roughness, ao] = await Promise.all(
      [maps.basecolor, maps.normal, maps.roughness, maps.ao].map((file) =>
        loader.loadAsync(assetUrl(dir + file)),
      ),
    );
    if (!basecolor || !normal || !roughness || !ao) return false;
    const anisotropy = Math.min(SCAN_ANISOTROPY, renderer.capabilities.getMaxAnisotropy());
    for (const texture of [basecolor, normal, roughness, ao]) {
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(repeat.x, repeat.y);
      texture.anisotropy = anisotropy;
    }
    // Colour is sRGB; normal, roughness and AO are data.
    basecolor.colorSpace = THREE.SRGBColorSpace;
    material.map = basecolor;
    material.normalMap = normal;
    material.normalScale.setScalar(scan.normalScale);
    material.roughnessMap = roughness;
    material.roughness = 1;
    material.aoMap = ao;
    material.aoMapIntensity = scan.aoIntensity;
    material.color.setHex(scan.tint);
    material.needsUpdate = true;
    return true;
  } catch (error) {
    console.warn(`textures not found in ${dir}; keeping the plain surface`, error);
    return false;
  }
}

/**
 * Loads the moss layer once and hands it to every patched material. The repeat is set in the
 * shader (MOSS_LAYER.tileMetres), so the textures only need to wrap.
 */
async function loadMoss(
  materials: Array<THREE.MeshStandardMaterial | null>,
  renderer: THREE.WebGLRenderer,
): Promise<boolean> {
  const loader = new THREE.TextureLoader();
  const { dir, maps } = MOSS_LAYER;
  try {
    const [colour, normal, roughness] = await Promise.all(
      [maps.basecolor, maps.normal, maps.roughness].map((file) =>
        loader.loadAsync(assetUrl(dir + file)),
      ),
    );
    if (!colour || !normal || !roughness) return false;
    const anisotropy = Math.min(SCAN_ANISOTROPY, renderer.capabilities.getMaxAnisotropy());
    for (const texture of [colour, normal, roughness]) {
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = anisotropy;
    }
    colour.colorSpace = THREE.SRGBColorSpace;
    for (const material of materials) {
      const uniforms = material ? varietyOf(material) : undefined;
      if (uniforms) setMossMaps(uniforms, { colour, normal, roughness });
    }
    return true;
  } catch (error) {
    console.warn(`moss textures not found in ${dir}; walls stay without moss`, error);
    return false;
  }
}

function standardMaterialOf(root: THREE.Object3D, name: string): THREE.MeshStandardMaterial | null {
  const mesh = root.getObjectByName(name);
  return mesh instanceof THREE.Mesh && mesh.material instanceof THREE.MeshStandardMaterial
    ? mesh.material
    : null;
}

/**
 * Puts the Megascans surfaces on the room: the floor tiles, the wall stone (one material shared
 * by all four walls) and the accent panels (one scan per panel, no repeat). Each loads on its own.
 */
export async function applyRoomTextures(
  room: THREE.Object3D,
  renderer: THREE.WebGLRenderer,
): Promise<void> {
  const floor = standardMaterialOf(room, 'floor');
  const walls = standardMaterialOf(room, 'wall_back');
  const accents = standardMaterialOf(room, 'wall_accent');
  const jobs: Array<Promise<boolean>> = [];
  if (floor) jobs.push(applyScan(floor, FLOOR_TEXTURE, FLOOR_REPEAT, renderer));
  if (walls) jobs.push(applyScan(walls, WALL_TEXTURE, WALL_REPEAT, renderer));
  if (accents) jobs.push(applyScan(accents, WALL_ACCENT.scan, { x: 1, y: 1 }, renderer));
  jobs.push(loadMoss([floor, walls], renderer));
  await Promise.all(jobs);
}

/**
 * Sets the filtering level on every scan texture under `root` (the room's floor, walls, accents
 * and the moss), for testing what it costs. Re-uploads the textures, so it hitches once.
 */
export function setScanAnisotropy(root: THREE.Object3D, level: number): void {
  const seen = new Set<THREE.Texture>();
  const apply = (texture: THREE.Texture | null | undefined): void => {
    if (!texture || seen.has(texture)) return;
    seen.add(texture);
    texture.anisotropy = level;
    texture.needsUpdate = true;
  };
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      apply(material.map);
      apply(material.normalMap);
      apply(material.roughnessMap);
      apply(material.aoMap);
      const uniforms = varietyOf(material);
      if (uniforms) {
        apply(uniforms.uMossMap.value);
        apply(uniforms.uMossNormalMap.value);
        apply(uniforms.uMossRoughMap.value);
      }
    }
  });
}

/** Fog that pulls the room into darkness at a distance. */
export function createFog(colour: number, density: number): THREE.FogExp2 {
  return new THREE.FogExp2(colour, density);
}
