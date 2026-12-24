import * as THREE from 'three';
import type { SurfaceVariety } from '../game/config';

/**
 * Surface variety (arena layout): breaks up the 2 m repeat of a scanned surface on a standard
 * material, in its own shader, without changing the scan's maps.
 *
 * All the noise comes from one small baked texture (buildNoiseData), so a pixel costs a handful of
 * texture reads rather than many hash evaluations.
 *
 * - Offset tiling: a slow noise splits the surface into irregular regions, and each reads the
 *   scan from its own offset (snapped so brick courses stay in line), blended at the edges. The
 *   colour, normal, roughness and AO all use the same offsets, so they stay together.
 * - Macro variation: world-space noise at a size that is not a multiple of the tile shifts the
 *   brightness, hue and roughness, so the grid rhythm goes.
 * - Moss and weathering: a second scan (the moss rock) is blended in where a mask says: up from
 *   the wall's base with a ragged edge and into its recesses first, in patches higher up, and in
 *   from the floor's edges. Walls also get water streaks from the top and grime at the base.
 */

/** Noise texture: its size in texels, and the base lattice cells across it (it tiles). */
const NOISE_SIZE = 256;
const NOISE_CELLS = 8;

/**
 * Tileable fractal value noise in four independent channels, stretched to 0..1 per channel. The
 * shader reads this instead of computing noise per pixel: one fetch replaces dozens of hashes.
 */
export function buildNoiseData(size = NOISE_SIZE, cells = NOISE_CELLS): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  const raw = new Float32Array(size * size * 4);
  const hash = (x: number, y: number, seed: number): number => {
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const noise = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const wrap = (n: number): number => ((n % period) + period) % period;
    const a = hash(wrap(x0), wrap(y0), seed);
    const b = hash(wrap(x0 + 1), wrap(y0), seed);
    const c = hash(wrap(x0), wrap(y0 + 1), seed);
    const d = hash(wrap(x0 + 1), wrap(y0 + 1), seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  for (let channel = 0; channel < 4; channel++) {
    let low = Infinity;
    let high = -Infinity;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        const value =
          0.6 * noise(u, v, cells, channel * 3 + 1) +
          0.3 * noise(u, v, cells * 2, channel * 3 + 2) +
          0.1 * noise(u, v, cells * 4, channel * 3 + 3);
        raw[(y * size + x) * 4 + channel] = value;
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    const span = Math.max(1e-6, high - low);
    for (let i = channel; i < raw.length; i += 4)
      data[i] = Math.round((((raw[i] ?? 0) - low) / span) * 255);
  }
  return data;
}

let sharedNoise: THREE.DataTexture | null = null;
function noiseTexture(): THREE.DataTexture {
  if (sharedNoise) return sharedNoise;
  const texture = new THREE.DataTexture(buildNoiseData(), NOISE_SIZE, NOISE_SIZE, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  sharedNoise = texture;
  return texture;
}

/** The uniforms one patched material uses. The debug panel writes these directly. */
export interface VarietyUniforms {
  uVarRepeat: { value: THREE.Vector2 };
  uVarScanTile: { value: number };
  uTileOn: { value: number };
  uTileCells: { value: number };
  uTileSnap: { value: THREE.Vector2 };
  uTileAxis: { value: THREE.Vector2 };
  uTileBlend: { value: number };
  uMacroScale: { value: number };
  uMacroStrength: { value: number };
  uMossMode: { value: number };
  uMossOn: { value: number };
  uMossMap: { value: THREE.Texture | null };
  uMossNormalMap: { value: THREE.Texture | null };
  uMossRoughMap: { value: THREE.Texture | null };
  uMossTile: { value: number };
  uMossTint: { value: THREE.Color };
  uMossReach: { value: number };
  uMossPatches: { value: number };
  uStreaks: { value: number };
  uGrime: { value: number };
  uFloorY: { value: number };
  uWallHeight: { value: number };
  uRoomHalf: { value: THREE.Vector2 };
  uVarNoise: { value: THREE.Texture };
}

export interface VarietyOptions {
  /** How many times the scan repeats across the mesh's UVs, as on its textures. */
  repeat: { x: number; y: number };
  /** Metres covered by one repeat of the scan. */
  scanTileMetres: number;
  floorY: number;
  wallHeight: number;
  roomHalf: { x: number; z: number };
  mossTileMetres: number;
  mossTint: THREE.ColorRepresentation;
}

const MOSS_MODE = { none: 0, wall: 1, floor: 2 } as const;

const VERTEX_HEAD = /* glsl */ `
uniform vec2 uVarRepeat;
varying vec3 vVarWorld;
varying vec2 vVarUv;
`;
const VERTEX_BODY = /* glsl */ `
vVarWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
vVarUv = uv * uVarRepeat;
`;

const FRAGMENT_HEAD = /* glsl */ `
uniform float uVarScanTile;
uniform float uTileOn;
uniform float uTileCells;
uniform vec2 uTileSnap;
uniform vec2 uTileAxis;
uniform float uTileBlend;
uniform float uMacroScale;
uniform float uMacroStrength;
uniform float uMossMode;
uniform float uMossOn;
uniform sampler2D uMossMap;
uniform sampler2D uMossNormalMap;
uniform sampler2D uMossRoughMap;
uniform float uMossTile;
uniform vec3 uMossTint;
uniform float uMossReach;
uniform float uMossPatches;
uniform float uStreaks;
uniform float uGrime;
uniform float uFloorY;
uniform float uWallHeight;
uniform vec2 uRoomHalf;
varying vec3 vVarWorld;
varying vec2 vVarUv;

uniform sampler2D uVarNoise;

// Baked noise (buildNoiseData): four independent 0..1 channels, ${NOISE_CELLS} lattice cells per
// repeat, so p is in cells. Two fetches at unrelated scales hide the texture's own repeat.
vec4 varNoise(vec2 p) {
  return texture(uVarNoise, p / ${NOISE_CELLS}.0);
}
float varHash2(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Set once per fragment (in main, before the maps are read) and shared by every map.
vec2 varOffA;
vec2 varOffB;
float varW;
float varMoss;
vec2 varMossUv;
vec2 varMossDx;
vec2 varMossDy;
float varMossBase;
float varMacro;
float varMacroHue;
float varStain;

vec2 varOffset(float index) {
  vec2 o = vec2(varHash2(vec2(index, 1.7)), varHash2(vec2(index, 9.3)));
  o = vec2(uTileSnap.x > 0.0 ? floor(o.x * uTileSnap.x) / uTileSnap.x : o.x,
           uTileSnap.y > 0.0 ? floor(o.y * uTileSnap.y) / uTileSnap.y : o.y);
  return o * uTileAxis * uTileOn;
}

// Reads a map at the two offsets for this fragment and blends them. The gradients come from the
// unshifted UVs, so the mip level is right and the region edges do not show a seam.
vec4 varSample(sampler2D s, vec2 uv) {
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);
  vec4 a = textureGrad(s, uv + varOffA, dx, dy);
  if (varW <= 0.0) return a;
  vec4 b = textureGrad(s, uv + varOffB, dx, dy);
  if (varW >= 1.0) return b;
  return mix(a, b, varW);
}

// The moss is read inside branches, where derivatives are undefined, so it uses gradients taken
// once in the prelude (uniform control flow).
vec4 varSampleMoss(sampler2D s) {
  vec4 a = textureGrad(s, varMossUv + varOffA, varMossDx, varMossDy);
  if (varW <= 0.0) return a;
  vec4 b = textureGrad(s, varMossUv + varOffB, varMossDx, varMossDy);
  if (varW >= 1.0) return b;
  return mix(a, b, varW);
}
`;

const FRAGMENT_PRELUDE = /* glsl */ `
{
  // Surface coordinates in metres: along and up a wall, or across the floor.
  bool isFloor = uMossMode > 1.5;
  float along = vVarWorld.x + vVarWorld.z;
  vec2 plane = isFloor ? vVarWorld.xz : vec2(along, vVarWorld.y);
  float h = vVarWorld.y - uFloorY;

  // Offset tiling regions (Quilez's noise-index technique), from the baked noise.
  float l = varNoise(vVarUv * uTileCells + 0.2).g * 8.0;
  float ia = floor(l);
  varOffA = varOffset(ia);
  varOffB = varOffset(ia + 1.0);
  varW = uTileOn > 0.0 ? smoothstep(0.5 - uTileBlend, 0.5 + uTileBlend, fract(l)) : 0.0;

  // Large-scale variation: two scales that do not line up, so neither repeat shows.
  vec2 mp = plane / uMacroScale;
  varMacro = 0.7 * varNoise(mp).r + 0.3 * varNoise(mp * 0.37 + vec2(0.31, 0.77)).r;
  varMacroHue = varNoise(mp * 0.59 + 0.61).g;

  float rag = varNoise(plane * 0.9 + 0.13).b;
  varMossBase = 0.0;
  varStain = 1.0;
  if (uMossMode > 0.5 && !isFloor) {
    // Wall: rises from the base with a ragged top, plus patches higher up.
    float base = 1.0 - smoothstep(uMossReach * 0.35, uMossReach, h + (rag - 0.5) * 1.6);
    float patches = smoothstep(0.64, 0.78, varNoise(plane * 0.32 + 0.77).a) * uMossPatches;
    varMossBase = clamp(base + patches, 0.0, 1.0);
    // Water streaks: noise stretched down the wall, stronger toward the top.
    float streak = smoothstep(0.55, 0.8, varNoise(vec2(along * 1.7, h * 0.11) + 0.5).r);
    streak *= smoothstep(uWallHeight * 0.2, uWallHeight * 0.85, h + (rag - 0.5) * 3.0);
    float grime = 1.0 - smoothstep(0.0, 1.1, h + (rag - 0.5) * 0.6);
    varStain = 1.0 - uStreaks * 0.45 * streak - uGrime * 0.4 * grime;
  } else if (isFloor) {
    // Floor: creeps in from the walls with a ragged edge.
    float edge = min(uRoomHalf.x - abs(vVarWorld.x), uRoomHalf.y - abs(vVarWorld.z));
    varMossBase = 1.0 - smoothstep(uMossReach * 0.3, uMossReach, edge + (rag - 0.5) * 1.2);
    float grime = 1.0 - smoothstep(0.0, 0.8, edge + (rag - 0.5) * 0.5);
    varStain = 1.0 - uGrime * 0.35 * grime;
  }
  varMossBase *= uMossOn;
  varMoss = 0.0;
  varMossUv = vVarUv * uVarScanTile / max(uMossTile, 1e-3);
  varMossDx = dFdx(varMossUv);
  varMossDy = dFdy(varMossUv);
}
`;

/** Rewrites a three.js shader chunk, replacing one exact snippet; throws if it is not there. */
function patchChunk(name: keyof typeof THREE.ShaderChunk, from: string, to: string): string {
  const chunk = THREE.ShaderChunk[name];
  if (!chunk.includes(from)) throw new Error(`surface variety: ${name} changed (no "${from}")`);
  return chunk.replace(from, to);
}

const MAP_CHUNK =
  patchChunk('map_fragment', 'texture2D( map, vMapUv )', 'varSample( map, vMapUv )') +
  /* glsl */ `
#ifdef USE_MAP
{
  // Macro brightness and a slight warm/cool drift.
  float m = mix(1.0, 0.6 + 0.8 * varMacro, uMacroStrength);
  vec3 hue = mix(vec3(0.93, 0.98, 1.06), vec3(1.06, 1.0, 0.9), varMacroHue);
  diffuseColor.rgb *= m * mix(vec3(1.0), hue, uMacroStrength);
  diffuseColor.rgb *= varStain;
  if (varMossBase > 0.001) {
    // Recesses (the darker parts of the scan) take the moss first.
    float lum = dot(sampledDiffuseColor.rgb, vec3(0.299, 0.587, 0.114));
    float recess = 1.0 - smoothstep(0.08, 0.4, lum);
    varMoss = smoothstep(0.15, 0.85, varMossBase * (0.6 + 0.9 * recess));
    vec3 moss = varSampleMoss(uMossMap).rgb * uMossTint;
    diffuseColor.rgb = mix(diffuseColor.rgb, moss * m * varStain, varMoss);
  }
}
#endif
`;

const ROUGHNESS_CHUNK =
  patchChunk(
    'roughnessmap_fragment',
    'texture2D( roughnessMap, vRoughnessMapUv )',
    'varSample( roughnessMap, vRoughnessMapUv )',
  ) +
  /* glsl */ `
roughnessFactor *= mix(1.0, 0.85 + 0.3 * varMacroHue, uMacroStrength);
if (varMoss > 0.0) roughnessFactor = mix(roughnessFactor, varSampleMoss(uMossRoughMap).g, varMoss);
`;

const NORMAL_CHUNK = patchChunk(
  'normal_fragment_maps',
  'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
  'vec3 mapN = mix( varSample( normalMap, vNormalMapUv ).xyz, varMoss > 0.0 ? varSampleMoss( uMossNormalMap ).xyz : vec3( 0.5, 0.5, 1.0 ), varMoss ) * 2.0 - 1.0;',
);

const AO_CHUNK = patchChunk(
  'aomap_fragment',
  'texture2D( aoMap, vAoMapUv ).r',
  'mix( varSample( aoMap, vAoMapUv ).r, 1.0, varMoss * 0.5 )',
);

/** The uniform values for a surface's variety settings. */
export function varietyValues(
  variety: SurfaceVariety,
): Partial<Record<keyof VarietyUniforms, unknown>> {
  return {
    uTileOn: variety.tiling ? 1 : 0,
    uTileCells: variety.tileCells,
    uTileBlend: variety.tileBlend,
    uMacroScale: variety.macroScale,
    uMacroStrength: variety.macroStrength,
    uMossMode: MOSS_MODE[variety.moss],
    uMossReach: variety.mossReach,
    uMossPatches: variety.mossPatches,
    uStreaks: variety.streaks,
    uGrime: variety.grime,
  };
}

/** Patches a standard material with surface variety. Returns its uniforms, also on `material.userData.variety`. */
export function applySurfaceVariety(
  material: THREE.MeshStandardMaterial,
  variety: SurfaceVariety,
  options: VarietyOptions,
): VarietyUniforms {
  const uniforms: VarietyUniforms = {
    uVarRepeat: { value: new THREE.Vector2(options.repeat.x, options.repeat.y) },
    uVarScanTile: { value: options.scanTileMetres },
    uTileOn: { value: variety.tiling ? 1 : 0 },
    uTileCells: { value: variety.tileCells },
    uTileSnap: { value: new THREE.Vector2(...variety.tileSnap) },
    uTileAxis: { value: new THREE.Vector2(...variety.tileAxis) },
    uTileBlend: { value: variety.tileBlend },
    uMacroScale: { value: variety.macroScale },
    uMacroStrength: { value: variety.macroStrength },
    uMossMode: { value: MOSS_MODE[variety.moss] },
    uMossOn: { value: 0 },
    uMossMap: { value: null },
    uMossNormalMap: { value: null },
    uMossRoughMap: { value: null },
    uMossTile: { value: options.mossTileMetres },
    uMossTint: { value: new THREE.Color(options.mossTint) },
    uMossReach: { value: variety.mossReach },
    uMossPatches: { value: variety.mossPatches },
    uStreaks: { value: variety.streaks },
    uGrime: { value: variety.grime },
    uFloorY: { value: options.floorY },
    uWallHeight: { value: options.wallHeight },
    uRoomHalf: { value: new THREE.Vector2(options.roomHalf.x, options.roomHalf.z) },
    uVarNoise: { value: noiseTexture() },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_BODY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_HEAD}`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\n${FRAGMENT_PRELUDE}`,
      )
      .replace('#include <map_fragment>', MAP_CHUNK)
      .replace('#include <roughnessmap_fragment>', ROUGHNESS_CHUNK)
      .replace('#include <normal_fragment_maps>', NORMAL_CHUNK)
      .replace('#include <aomap_fragment>', AO_CHUNK);
  };
  material.customProgramCacheKey = () => 'surface-variety';
  material.userData.variety = uniforms;
  material.needsUpdate = true;
  return uniforms;
}

/** The variety uniforms of a patched material, or undefined. */
export function varietyOf(material: THREE.Material): VarietyUniforms | undefined {
  return (material.userData as { variety?: VarietyUniforms }).variety;
}

/** Turns the moss layer on for a patched material, once its maps are loaded. */
export function setMossMaps(
  uniforms: VarietyUniforms,
  maps: { colour: THREE.Texture; normal: THREE.Texture; roughness: THREE.Texture },
): void {
  uniforms.uMossMap.value = maps.colour;
  uniforms.uMossNormalMap.value = maps.normal;
  uniforms.uMossRoughMap.value = maps.roughness;
  uniforms.uMossOn.value = 1;
}
