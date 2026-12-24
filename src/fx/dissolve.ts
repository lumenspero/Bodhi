import * as THREE from 'three';

/**
 * Dissolve (M2.3): a noise threshold that eats a part away, with a glowing edge where it breaks.
 * Used for hand death and regrowth, pawn death and Bodhi's death. Noise is taken in world space,
 * so every part of one figure dissolves along the same front.
 */
export interface DissolveOptions {
  /** Noise frequency per world unit. */
  scale: number;
  /** Width of the glowing edge, in noise units (0..1). */
  edgeWidth: number;
  colour: THREE.ColorRepresentation;
  glow: number;
}

export const DISSOLVE_DEFAULTS: DissolveOptions = {
  scale: 3.0,
  edgeWidth: 0.12,
  colour: 0xff5a1f,
  glow: 2.2,
};

export interface DissolveUniforms {
  uDissolve: THREE.IUniform<number>;
  uDissolveScale: THREE.IUniform<number>;
  uDissolveEdge: THREE.IUniform<number>;
  uDissolveColour: THREE.IUniform<THREE.Color>;
  uDissolveGlow: THREE.IUniform<number>;
}

/** Fresh uniforms for one dissolving part. Progress 0 is whole, 1 is gone. */
export function createDissolveUniforms(
  options: DissolveOptions = DISSOLVE_DEFAULTS,
): DissolveUniforms {
  return {
    uDissolve: { value: 0 },
    uDissolveScale: { value: options.scale },
    uDissolveEdge: { value: options.edgeWidth },
    uDissolveColour: { value: new THREE.Color(options.colour) },
    uDissolveGlow: { value: options.glow },
  };
}

export const DISSOLVE_VERTEX_HEAD = /* glsl */ `
varying vec3 vDissolveWorld;
`;

/** Vertex tail. `local` is the local-space expression: `transformed` or `position`. */
export function dissolveVertexTail(local: string): string {
  return `vDissolveWorld = (modelMatrix * vec4(${local}, 1.0)).xyz;`;
}

export const DISSOLVE_FRAGMENT_HEAD = /* glsl */ `
uniform float uDissolve;
uniform float uDissolveScale;
uniform float uDissolveEdge;
uniform vec3 uDissolveColour;
uniform float uDissolveGlow;
varying vec3 vDissolveWorld;

float dissolveHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float dissolveNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(dissolveHash(i), dissolveHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(dissolveHash(i + vec3(0.0, 1.0, 0.0)), dissolveHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(dissolveHash(i + vec3(0.0, 0.0, 1.0)), dissolveHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(dissolveHash(i + vec3(0.0, 1.0, 1.0)), dissolveHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

// Two octaves, weighted so the field stays within 0..1.
float dissolveField(vec3 p) {
  vec3 q = p * uDissolveScale;
  return 0.66 * dissolveNoise(q) + 0.34 * dissolveNoise(q * 2.03 + 7.1);
}

// Discards eaten pixels. Returns the edge glow: 1 on the front, 0 away from it and when whole.
float dissolveEdgeMask() {
  float field = dissolveField(vDissolveWorld);
  if (uDissolve > 0.0 && field < uDissolve) discard;
  return step(0.0001, uDissolve) * (1.0 - smoothstep(uDissolve, uDissolve + uDissolveEdge, field));
}
`;

/** Emissive tail for MeshStandardMaterial, placed after `#include <emissivemap_fragment>`. */
export const DISSOLVE_STANDARD_TAIL = /* glsl */ `
totalEmissiveRadiance += uDissolveColour * uDissolveGlow * dissolveEdgeMask();
`;

/** Colour tail for the eye shader, placed before its final `gl_FragColor` write. */
export const DISSOLVE_EYE_TAIL = /* glsl */ `
col += uDissolveColour * uDissolveGlow * dissolveEdgeMask();
`;

const handles = new WeakMap<THREE.Object3D, DissolveUniforms>();
const uniformsByMaterial = new WeakMap<THREE.Material, DissolveUniforms>();
const patchedMaterials = new WeakSet<THREE.Material>();

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function patchStandard(material: THREE.MeshStandardMaterial): void {
  if (patchedMaterials.has(material)) return;
  patchedMaterials.add(material);
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    const uniforms = uniformsByMaterial.get(material);
    if (uniforms !== undefined) Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${DISSOLVE_VERTEX_HEAD}`)
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\n${dissolveVertexTail('transformed')}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${DISSOLVE_FRAGMENT_HEAD}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\n${DISSOLVE_STANDARD_TAIL}`,
      );
  };
  const baseKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${baseKey()}+dissolve`;
  material.needsUpdate = true;
}

/**
 * Puts one dissolve front on every part under `root`: standard materials get the shader patch,
 * and eye materials take the same uniform objects, so the whole part eats away together.
 * Each root gets its own front, so a hand can dissolve while the body stays whole.
 */
export function applyDissolve(root: THREE.Object3D, options?: DissolveOptions): DissolveUniforms {
  const uniforms = createDissolveUniforms(options);
  handles.set(root, uniforms);
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const material of materials) {
      if (material instanceof THREE.ShaderMaterial) {
        if (material.uniforms.uDissolve !== undefined) Object.assign(material.uniforms, uniforms);
        continue;
      }
      if (material instanceof THREE.MeshStandardMaterial) {
        uniformsByMaterial.set(material, uniforms);
        patchStandard(material);
      }
    }
  });
  return uniforms;
}

/** Sets how far a root has dissolved: 0 whole, 1 gone. Returns false if the root has none. */
export function setDissolve(root: THREE.Object3D, progress: number): boolean {
  const uniforms = handles.get(root);
  if (uniforms === undefined) return false;
  uniforms.uDissolve.value = clamp01(progress);
  return true;
}

/** The dissolve uniforms for a root, or undefined if `applyDissolve` has not run on it. */
export function dissolveOf(root: THREE.Object3D): DissolveUniforms | undefined {
  return handles.get(root);
}
