import * as THREE from 'three';

/**
 * Spectral arm material (M2.1), matched to the reference art: a near-black, dark-maroon arm with a
 * thin red rim light along its silhouette. The arm keeps its baked normal map and detail, and is
 * tinted down to a dark base. The watercolour behind the arms is a screen effect (spectral-trail.ts).
 */
export interface SpectralOptions {
  /** Multiplies the baked colour: a dark base keeps the arm near-black, as in the reference. */
  baseTint: THREE.ColorRepresentation;
  colour: THREE.ColorRepresentation;
  rimStrength: number;
  rimPower: number;
}

export const SPECTRAL_DEFAULTS: SpectralOptions = {
  baseTint: 0x1a0e0e,
  colour: 0xb0141a,
  rimStrength: 0.9,
  rimPower: 4.0,
};

export interface SpectralUniforms {
  uColour: THREE.IUniform<THREE.Color>;
  uRimStrength: THREE.IUniform<number>;
  uRimPower: THREE.IUniform<number>;
}

const uniformsByMaterial = new WeakMap<THREE.Material, SpectralUniforms>();

/**
 * Nexus clip (M3.3, rules doc section 8): a long arm is drawn only where its `arm_s` vertex attribute
 * (distance along the arm, from the cut) is below the limit, so length appears only as it passes the
 * nexus on Bodhi's back. The glTF attribute is `_ARM_S`, which GLTFLoader names `_arm_s`.
 */
export interface NexusClip {
  limit: THREE.IUniform<number>;
}

const NEXUS_VERTEX_HEAD = /* glsl */ `
attribute float _arm_s;
varying float vArmS;
`;
const NEXUS_VERTEX_BODY = /* glsl */ `
vArmS = _arm_s;
`;
const NEXUS_FRAGMENT_HEAD = /* glsl */ `
uniform float uNexusLimit;
varying float vArmS;
`;
const NEXUS_DISCARD = /* glsl */ `
if (vArmS >= uNexusLimit) discard;
`;

/** Adds the nexus discard to a shader being compiled. */
function patchNexus(shader: THREE.WebGLProgramParametersWithUniforms, nexus: NexusClip): void {
  shader.uniforms.uNexusLimit = nexus.limit;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${NEXUS_VERTEX_HEAD}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${NEXUS_VERTEX_BODY}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${NEXUS_FRAGMENT_HEAD}`)
    .replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>\n${NEXUS_DISCARD}`,
    );
}

/**
 * Shadow depth material with the same nexus clip, so hidden length casts no shadow either.
 * Set it as the mesh's customDepthMaterial.
 */
export function createNexusDepthMaterial(nexus: NexusClip): THREE.MeshDepthMaterial {
  const material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  material.onBeforeCompile = (shader) => patchNexus(shader, nexus);
  material.customProgramCacheKey = () => 'nexus-depth-v1';
  return material;
}

const FRAGMENT_HEAD = /* glsl */ `
uniform vec3 uColour;
uniform float uRimStrength;
uniform float uRimPower;
`;

const FRAGMENT_TAIL = /* glsl */ `
{
  vec3 specNormal = normalize(normal);
  vec3 specView = normalize(vViewPosition);
  float rim = pow(1.0 - max(dot(specNormal, specView), 0.0), uRimPower);
  totalEmissiveRadiance += uColour * rim * uRimStrength;
}
`;

/** Creates the spectral arm material. Source maps are reused, so the arm's colour and normals stay. */
export function createSpectralArmMaterial(
  source: THREE.MeshStandardMaterial | null,
  options: SpectralOptions = SPECTRAL_DEFAULTS,
  nexus?: NexusClip,
  shared?: SpectralUniforms,
): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    map: source?.map ?? null,
    normalMap: source?.normalMap ?? null,
    color: options.baseTint,
    roughness: source?.roughness ?? 0.85,
    metalness: 0,
  });

  const uniforms: SpectralUniforms = shared ?? {
    uColour: { value: new THREE.Color(options.colour) },
    uRimStrength: { value: options.rimStrength },
    uRimPower: { value: options.rimPower },
  };
  uniformsByMaterial.set(material, uniforms);

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_HEAD}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\n${FRAGMENT_TAIL}`,
      );
    if (nexus) patchNexus(shader, nexus);
  };
  material.customProgramCacheKey = () => (nexus ? 'spectral-arm-v5-nexus' : 'spectral-arm-v5');
  return material;
}

/**
 * Swaps every arm mesh's material under `root` for a spectral one, keeping each mesh's maps.
 * A mesh with several materials (a long arm: original arm and extension) gets one spectral material
 * per slot. Eye meshes (nodes named `eye_*`) keep their own emissive material, so they stay bright.
 * With `nexus`, every arm material also clips at the nexus, and so does its shadow.
 */
export function applySpectralArms(
  root: THREE.Object3D,
  options?: SpectralOptions,
  nexus?: NexusClip,
): number {
  let count = 0;
  const swap = (current: THREE.Material | undefined): THREE.MeshStandardMaterial =>
    createSpectralArmMaterial(
      current instanceof THREE.MeshStandardMaterial ? current : null,
      options,
      nexus,
    );
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || obj.name.startsWith('eye_')) return;
    obj.material =
      Array.isArray(obj.material) && obj.material.length > 1
        ? obj.material.map((m: THREE.Material) => swap(m))
        : swap(Array.isArray(obj.material) ? obj.material[0] : obj.material);
    if (nexus) obj.customDepthMaterial = createNexusDepthMaterial(nexus);
    count += 1;
  });
  return count;
}

/** Test and debug hook: the uniforms behind a spectral material, or undefined for other materials. */
export function spectralUniformsOf(material: THREE.Material): SpectralUniforms | undefined {
  return uniformsByMaterial.get(material);
}

/**
 * A spectral material that matches `arm` (another spectral material): the same base tint and maps, and
 * the same rim uniforms (shared, so a rim or glow tweak on the arm reaches it too). No nexus clip.
 * Without a spectral `arm`, the defaults.
 */
export function createSpectralLike(
  arm: THREE.Material | null | undefined,
  withMaps = true,
): THREE.MeshStandardMaterial {
  const src = arm instanceof THREE.MeshStandardMaterial ? arm : null;
  const shared = arm ? uniformsByMaterial.get(arm) : undefined;
  const material = createSpectralArmMaterial(
    withMaps ? src : null,
    SPECTRAL_DEFAULTS,
    undefined,
    shared,
  );
  if (src) material.color.copy(src.color);
  return material;
}
