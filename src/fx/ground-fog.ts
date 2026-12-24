import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { FOG, GROUND_FOG, ROOM, WALL_MIST } from '../game/config';

/**
 * Ground fog (M2.5): a post-process pass. For every pixel it rebuilds the world position from the
 * depth buffer, marches the view ray through a layer above the floor, and gathers drifting noise
 * density that is thickest at the floor. The march stops at whatever the pixel shows, so the fog
 * wraps round the figure. A per-pixel jitter on the start point hides step banding.
 *
 * The march and the wall mist's noise are soft, so they are worked out at a share of the render
 * resolution (GROUND_FOG.resolution) in a pass of their own. Both only blend toward the fog colour, so
 * all that pass has to keep is how much of the scene is left, and the depth it was measured at. The
 * effect then scales it up by depth: each pixel takes the samples at its own distance, so the fog
 * behind a figure does not bleed over its edge. The upper walls' fade to black is exact, per pixel.
 */
export interface GroundFog {
  readonly effect: Effect;
  setDensity(density: number): void;
  /** Sets a wall mist uniform: uMistAmount, uMistReach, uMistHeight, uMistScale, uFadeStart, uFadeEnd. */
  setMist(name: WallMistUniform, value: number): void;
  setTime(seconds: number): void;
  /** Resolution of the fog pass as a share of the render resolution, 0.25 to 1. */
  setResolution(share: number): void;
  dispose(): void;
}

export type WallMistUniform =
  'uMistAmount' | 'uMistReach' | 'uMistHeight' | 'uMistScale' | 'uFadeStart' | 'uFadeEnd';

/** The fog's baked noise: texels per side, and lattice cells per repeat (it tiles). */
const FOG_NOISE_SIZE = 64;
const FOG_NOISE_CELLS = 16;

/**
 * Tileable 3D value noise, one octave, 0..1 in a single byte channel. The fog reads it instead of
 * hashing per sample: its march does 10 steps of 2 reads instead of 16 steps of 16 hashes.
 */
export function buildFogNoise(size = FOG_NOISE_SIZE, cells = FOG_NOISE_CELLS): Uint8Array {
  const lattice = new Float32Array(cells * cells * cells);
  let seed = 1234567;
  for (let i = 0; i < lattice.length; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    lattice[i] = seed / 4294967296;
  }
  const at = (x: number, y: number, z: number): number =>
    lattice[
      (((z % cells) + cells) % cells) * cells * cells +
        (((y % cells) + cells) % cells) * cells +
        (((x % cells) + cells) % cells)
    ] ?? 0;
  const smooth = (t: number): number => t * t * (3 - 2 * t);
  const data = new Uint8Array(size * size * size);
  const per = cells / size;
  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const fx = x * per;
        const fy = y * per;
        const fz = z * per;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const z0 = Math.floor(fz);
        const u = smooth(fx - x0);
        const v = smooth(fy - y0);
        const w = smooth(fz - z0);
        const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
        const value = lerp(
          lerp(
            lerp(at(x0, y0, z0), at(x0 + 1, y0, z0), u),
            lerp(at(x0, y0 + 1, z0), at(x0 + 1, y0 + 1, z0), u),
            v,
          ),
          lerp(
            lerp(at(x0, y0, z0 + 1), at(x0 + 1, y0, z0 + 1), u),
            lerp(at(x0, y0 + 1, z0 + 1), at(x0 + 1, y0 + 1, z0 + 1), u),
            v,
          ),
          w,
        );
        data[(z * size + y) * size + x] = Math.round(value * 255);
      }
    }
  }
  return data;
}

function fogNoiseTexture(): THREE.Data3DTexture {
  const texture = new THREE.Data3DTexture(
    buildFogNoise(),
    FOG_NOISE_SIZE,
    FOG_NOISE_SIZE,
    FOG_NOISE_SIZE,
  );
  texture.format = THREE.RedFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.wrapR = THREE.RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/** How far the march may reach, in world units. */
const MAX_DISTANCE = 30;

/** Rebuilding positions from the depth buffer, for both passes. */
const CAMERA_GLSL = /* glsl */ `
uniform float uFloorY;
uniform vec2 uHalfExtent;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform float uMistReach;

vec3 fogWorldAt(vec2 uv, float depth) {
  vec4 view = uProjInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return (uCamWorld * vec4(view.xyz / view.w, 1.0)).xyz;
}

// Distance in front of the camera.
float fogViewDepth(float depth) {
  float z = depth * 2.0 - 1.0;
  return -(uProjInv[2][2] * z + uProjInv[3][2]) / (uProjInv[2][3] * z + uProjInv[3][3]);
}

// 1 at a wall, 0 at uMistReach from it.
float fogNearWall(vec3 world) {
  float toWall = min(uHalfExtent.x - abs(world.x), uHalfExtent.y - abs(world.z));
  return 1.0 - smoothstep(0.0, uMistReach, toWall);
}
`;

/** The soft part, at reduced resolution: r is the share of the scene left, g the view depth. */
const AMOUNT_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const AMOUNT_FRAGMENT = /* glsl */ `
precision highp sampler3D;
varying vec2 vUv;
uniform sampler2D uDepth;
uniform float uTime;
uniform float uDensity;
uniform float uScale;
uniform float uSpeed;
uniform float uHeight;
uniform float uMistAmount;
uniform float uMistHeight;
uniform float uMistScale;
uniform highp sampler3D uFogNoise;
${CAMERA_GLSL}
// Baked tileable 3D value noise (buildFogNoise): one texture read replaces eight hashes.
float fogNoise(vec3 x) {
  return texture(uFogNoise, x / ${FOG_NOISE_CELLS}.0).r;
}

float fogFbm(vec3 p) {
  return 0.65 * fogNoise(p) + 0.35 * fogNoise(p * 2.1 + 3.7);
}

float fogDensityAt(vec3 w, vec2 warp) {
  float h = clamp((w.y - uFloorY) / uHeight, 0.0, 1.0);
  float ground = (1.0 - h) * (1.0 - h);
  float t = uTime * uSpeed;
  vec3 p = vec3(w.x, w.y * 2.0, w.z) * uScale;
  p.xz += warp + vec2(t, t * 0.6);
  float mask = smoothstep(0.3, 0.75, fogFbm(p));
  // The walls stand at the room's edge now, so the fog rolls right up to them.
  return uDensity * ground * mask;
}

// Wall mist: from where the pixel's surface is, no march. It clings to the walls, thickest low down
// and drifting. The void itself is left alone.
float wallMist(vec3 world, float depth) {
  if (depth >= 1.0 || uMistAmount <= 0.0) return 0.0;
  float nearWall = fogNearWall(world);
  if (nearWall <= 0.0) return 0.0;
  float toWall = min(uHalfExtent.x - abs(world.x), uHalfExtent.y - abs(world.z));
  float h = world.y - uFloorY;
  float low = 1.0 - smoothstep(0.0, uMistHeight, h);
  float t = uTime * uSpeed;
  vec3 q = vec3(world.x + world.z, h * 1.5, toWall) * uMistScale + vec3(t, -t * 0.4, t * 0.3);
  float drift = smoothstep(0.25, 0.8, fogFbm(q));
  return clamp(uMistAmount * nearWall * (0.35 + 0.65 * low) * drift, 0.0, 1.0);
}

float groundFog(vec3 ro, vec3 dir, float t0, float t1) {
  const int STEPS = 10;
  float stepLen = (t1 - t0) / float(STEPS);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  // One warp per pixel, from where the ray enters the layer: the rolling motion at a fraction
  // of the cost of warping every step.
  float tw = uTime * uSpeed;
  vec3 entry = (ro + dir * t0) * uScale * 0.5;
  vec2 warp = (vec2(fogNoise(entry + vec3(tw, 0.0, 0.0)), fogNoise(entry + vec3(5.2, 1.3, -tw))) - 0.5) * 1.5;
  float transmittance = 1.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + dir * (t0 + (float(i) + jitter) * stepLen);
    transmittance *= exp(-fogDensityAt(p, warp) * stepLen);
    if (transmittance < 0.02) break;
  }
  return transmittance;
}

void main() {
  float depth = texture2D(uDepth, vUv).r;
  vec3 world = fogWorldAt(vUv, depth);
  vec3 ro = uCamPos;
  vec3 ray = world - ro;
  float len = length(ray);
  vec3 dir = ray / max(len, 1e-5);
  float top = uFloorY + uHeight;
  float t0 = 0.0;
  float t1 = min(len, ${MAX_DISTANCE.toFixed(1)});
  if (abs(dir.y) > 1e-5) {
    float ta = (uFloorY - ro.y) / dir.y;
    float tb = (top - ro.y) / dir.y;
    t0 = max(t0, min(ta, tb));
    t1 = min(t1, max(ta, tb));
  } else if (ro.y < uFloorY || ro.y > top) {
    t1 = -1.0;
  }
  float left = 1.0;
  if (t1 > t0 && uDensity > 0.0) left = groundFog(ro, dir, t0, t1);
  left *= 1.0 - wallMist(world, depth);
  gl_FragColor = vec4(left, fogViewDepth(depth), 0.0, 1.0);
}
`;

/** The full-resolution part: scales the fog up by depth, then fades the upper walls to darkness. */
const FRAGMENT = /* glsl */ `
uniform sampler2D uAmount;
uniform vec2 uAmountSize;
uniform vec3 uColour;
uniform float uFadeStart;
uniform float uFadeEnd;
uniform vec3 uVoid;
${CAMERA_GLSL}
// The four fog samples round this pixel, weighed by nearness on screen and, strongly, in depth.
float fogLeft(vec2 uv, float viewDepth) {
  vec2 at = uv * uAmountSize - 0.5;
  vec2 base = floor(at);
  vec2 f = at - base;
  float sum = 0.0;
  float total = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(i & 1, i >> 1);
    vec2 texel = clamp(base + o, vec2(0.0), uAmountSize - 1.0);
    vec2 s = texelFetch(uAmount, ivec2(texel), 0).rg;
    vec2 w2 = mix(1.0 - f, f, o);
    float apart = (s.g - viewDepth) / viewDepth;
    float w = (w2.x * w2.y + 1e-4) / (4e-4 + apart * apart);
    sum += s.r * w;
    total += w;
  }
  return sum / total;
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  vec3 colour = mix(uColour, inputColor.rgb, fogLeft(uv, fogViewDepth(depth)));
  if (depth < 1.0 && uFadeEnd > uFadeStart) {
    // The upper walls fade into the room's darkness, so their top edge does not show against the void.
    vec3 world = fogWorldAt(uv, depth);
    colour = mix(colour, uVoid, smoothstep(uFadeStart, uFadeEnd, world.y - uFloorY) * fogNearWall(world));
  }
  outputColor = vec4(colour, inputColor.a);
}
`;

class GroundFogEffect extends Effect {
  private readonly camera: THREE.Camera;
  /** The reduced-resolution fog pass: r the share of the scene left, g the view depth. */
  private readonly amount: THREE.WebGLRenderTarget;
  private readonly quad: FullScreenQuad;
  private readonly amountMaterial: THREE.ShaderMaterial;
  private readonly full = new THREE.Vector2(1, 1);
  private share: number = GROUND_FOG.resolution;

  constructor(camera: THREE.Camera) {
    super('GroundFogEffect', FRAGMENT, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, THREE.Uniform>([
        ['uTime', new THREE.Uniform(0)],
        ['uDensity', new THREE.Uniform(GROUND_FOG.density as number)],
        ['uColour', new THREE.Uniform(new THREE.Color(GROUND_FOG.colour))],
        ['uScale', new THREE.Uniform(GROUND_FOG.scale)],
        ['uSpeed', new THREE.Uniform(GROUND_FOG.speed)],
        ['uFloorY', new THREE.Uniform(ROOM.floorY)],
        ['uHeight', new THREE.Uniform(GROUND_FOG.height)],
        ['uHalfExtent', new THREE.Uniform(new THREE.Vector2(ROOM.halfWidth, ROOM.depth))],
        ['uProjInv', new THREE.Uniform(new THREE.Matrix4())],
        ['uCamWorld', new THREE.Uniform(new THREE.Matrix4())],
        ['uCamPos', new THREE.Uniform(new THREE.Vector3())],
        ['uMistAmount', new THREE.Uniform(WALL_MIST.amount as number)],
        ['uMistReach', new THREE.Uniform(WALL_MIST.reach as number)],
        ['uMistHeight', new THREE.Uniform(WALL_MIST.height as number)],
        ['uMistScale', new THREE.Uniform(WALL_MIST.scale as number)],
        ['uFadeStart', new THREE.Uniform(WALL_MIST.fadeStart as number)],
        ['uFadeEnd', new THREE.Uniform(WALL_MIST.fadeEnd as number)],
        ['uVoid', new THREE.Uniform(new THREE.Color(FOG.colour))],
        ['uFogNoise', new THREE.Uniform(fogNoiseTexture())],
        ['uAmount', new THREE.Uniform(null)],
        ['uAmountSize', new THREE.Uniform(new THREE.Vector2(1, 1))],
      ]),
    });
    this.camera = camera;
    this.amount = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    this.amount.texture.name = 'GroundFog.Amount';
    const uAmount = this.uniforms.get('uAmount');
    if (uAmount) uAmount.value = this.amount.texture;
    // The two passes share their uniform objects, so a value set on the effect reaches both.
    this.amountMaterial = new THREE.ShaderMaterial({
      name: 'GroundFogAmount',
      vertexShader: AMOUNT_VERTEX,
      fragmentShader: AMOUNT_FRAGMENT,
      uniforms: { ...Object.fromEntries(this.uniforms), uDepth: new THREE.Uniform(null) },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.amountMaterial);
  }

  /** Called by the effect pass every frame, before it draws: the camera, then the soft fog pass. */
  override update(renderer: THREE.WebGLRenderer): void {
    this.syncCamera();
    const depth = this.amountMaterial.uniforms.uDepth;
    if (!depth?.value) return; // no depth yet (or a test without a renderer)
    renderer.setRenderTarget(this.amount);
    this.quad.render(renderer);
  }

  override setDepthTexture(depthTexture: THREE.Texture): void {
    const depth = this.amountMaterial.uniforms.uDepth;
    if (depth) depth.value = depthTexture;
  }

  override setSize(width: number, height: number): void {
    this.full.set(width, height);
    const w = Math.max(1, Math.ceil(width * this.share));
    const h = Math.max(1, Math.ceil(height * this.share));
    this.amount.setSize(w, h);
    this.uniform<THREE.Vector2>('uAmountSize').set(w, h);
  }

  setResolution(share: number): void {
    this.share = Math.min(1, Math.max(0.25, share));
    this.setSize(this.full.x, this.full.y);
  }

  override dispose(): void {
    this.amount.dispose();
    this.amountMaterial.dispose();
    this.quad.dispose();
    super.dispose();
  }

  syncCamera(): void {
    this.camera.updateMatrixWorld();
    this.uniform<THREE.Matrix4>('uProjInv').copy(this.camera.projectionMatrixInverse);
    this.uniform<THREE.Matrix4>('uCamWorld').copy(this.camera.matrixWorld);
    this.uniform<THREE.Vector3>('uCamPos').setFromMatrixPosition(this.camera.matrixWorld);
  }

  uniform<T>(name: string): T {
    const uniform = this.uniforms.get(name);
    if (uniform === undefined) throw new Error(`missing fog uniform ${name}`);
    return uniform.value as T;
  }

  setUniform(name: string, value: number): void {
    const uniform = this.uniforms.get(name);
    if (uniform !== undefined) uniform.value = value;
  }
}

export function createGroundFog(camera: THREE.Camera): GroundFog {
  const effect = new GroundFogEffect(camera);
  return {
    effect,
    setDensity(density) {
      effect.setUniform('uDensity', Math.max(0, density));
    },
    setTime(seconds) {
      effect.setUniform('uTime', seconds);
    },
    setMist(name, value) {
      effect.setUniform(name, value);
    },
    setResolution(share) {
      effect.setResolution(share);
    },
    dispose() {
      effect.dispose();
    },
  };
}
