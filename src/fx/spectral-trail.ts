import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { BODHI, SPECTRAL_TRAIL } from '../game/config';
import { dissolveOf } from './dissolve';
import { buildNoiseData } from './surface-variety';

/**
 * Spectral trail: wet red watercolour that bleeds off Bodhi's arms as they move (no particles). The arms and his body are not touched: it is only painted behind them.
 *
 * Each frame, mostly at a share of the render resolution:
 * 1. Strokes: each arm's bones paint the path they took since the last frame, as one brush stroke
 *    without gaps, however fast the arm. A quicker arm carries more paint; one on its way back from an
 *    attack carries none, so it does not drag the paint home with it.
 * 2. Paint: last frame's paint coasts on with the speed of the arm that left it, slows, and spreads
 *    outward, further in some places than in others, so its border grows lobes. Then the new strokes
 *    go on top. Its age is kept apart from its shape: old paint breaks up where it lies.
 * 3. Drawing (the effect itself): a thin glaze with fine contour lines along its border.
 * A mask of the arms and the body, at full resolution, keeps the paint off them.
 *
 * The paint is a picture, so a moving camera would smear it. Bodhi never leaves his spot, so each
 * pixel is looked up through a plane standing at him, seen from last frame's camera.
 */

/** The layer the arm meshes join, so the mask pass can draw them alone (Stage uses 5 and 6). */
export const TRAIL_LAYER = 7;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const STROKE_VERTEX = /* glsl */ `
attribute vec4 aFrom;
attribute vec4 aTo;
attribute vec2 aInk;
attribute vec3 aFromSpeed;
attribute vec3 aToSpeed;
uniform float uReach;
varying vec4 vSpeed;
varying vec2 vAt;
varying vec4 vEnds;
varying vec4 vSize;
varying vec2 vInk;
void main() {
  vec3 a = (viewMatrix * vec4(aFrom.xyz, 1.0)).xyz;
  vec3 b = (viewMatrix * vec4(aTo.xyz, 1.0)).xyz;
  vInk = aInk;
  if (a.z > -0.5 || b.z > -0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // How fast the ends cross the picture, as metres a second on the plane at Bodhi.
  vec3 u = mat3(viewMatrix) * aFromSpeed;
  vec3 v = mat3(viewMatrix) * aToSpeed;
  vSpeed = vec4(u.xy / -a.z + a.xy * u.z / (a.z * a.z), v.xy / -b.z + b.xy * v.z / (b.z * b.z)) * uReach;
  // On the picture plane one metre away, where the stroke is a flat capsule.
  vEnds = vec4(a.xy / -a.z, b.xy / -b.z);
  vSize = vec4(aFrom.w / -a.z, aTo.w / -b.z, -a.z, -b.z);
  float reach = max(vSize.x, vSize.y);
  vec2 along = vEnds.zw - vEnds.xy;
  along = length(along) > 1e-5 ? normalize(along) : vec2(1.0, 0.0);
  vec2 across = vec2(-along.y, along.x);
  vec2 end = position.x < 0.0 ? vEnds.xy : vEnds.zw;
  vAt = end + (along * position.x + across * position.y) * reach;
  gl_Position = vec4(vAt * vec2(projectionMatrix[0][0], projectionMatrix[1][1]), 0.0, 1.0);
}
`;

const STROKE_FRAGMENT = /* glsl */ `
varying vec2 vAt;
varying vec4 vEnds;
varying vec4 vSize;
varying vec2 vInk;
varying vec4 vSpeed;
void main() {
  vec2 along = vEnds.zw - vEnds.xy;
  float h = clamp(dot(vAt - vEnds.xy, along) / max(dot(along, along), 1e-10), 0.0, 1.0);
  float inside = 1.0 - length(vAt - vEnds.xy - along * h) / mix(vSize.x, vSize.y, h);
  if (inside <= 0.0) discard;
  float paint = mix(vInk.x, vInk.y, h) * smoothstep(0.0, 0.5, inside);
  if (paint <= 0.01) discard;
  gl_FragColor = vec4(paint, mix(vSize.z, vSize.w, h), mix(vSpeed.xy, vSpeed.zw, h));
  // Where strokes overlap, the thickest one wins.
  gl_FragDepth = 1.0 - clamp(paint, 0.0, 1.0);
}
`;

const MEMORY_FRAGMENT = /* glsl */ `
varying vec2 vUv;
// Paint: how thick (its border is where this runs out), age (1 fresh, 0 gone), distance from the
// camera, and how soon the paper lets go of it. Drift: metres a second across the plane at Bodhi.
layout(location = 0) out vec4 oPaint;
layout(location = 1) out vec4 oDrift;
uniform sampler2D uStrokes;
uniform sampler2D uPaint;
uniform sampler2D uDrift;
uniform sampler2D uNoise;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform mat4 uPrevViewProj;
uniform vec3 uCentre;
uniform vec3 uForward;
uniform float uTime;
uniform float uDt;
uniform float uLife;
uniform float uRise;
uniform float uSpread;
uniform float uDetail;
uniform float uMomentum;
uniform float uDrag;

/** Where a point was in the last picture, or outside it. */
vec2 placeBefore(vec3 world) {
  vec4 clip = uPrevViewProj * vec4(world, 1.0);
  return clip.w > 0.0 ? clip.xy / clip.w * 0.5 + 0.5 : vec2(-1.0);
}

bool inside(vec2 uv) {
  return all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)));
}

vec4 paintBefore(vec3 world) {
  vec2 uv = placeBefore(world);
  return inside(uv) ? texture2D(uPaint, uv) : vec4(0.0);
}

vec2 driftBefore(vec3 world) {
  vec2 uv = placeBefore(world);
  return inside(uv) ? texture2D(uDrift, uv).xy : vec2(0.0);
}

void main() {
  oPaint = vec4(0.0);
  oDrift = vec4(0.0);
  // The point behind this pixel on the upright plane at Bodhi, facing the camera.
  vec4 view = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize((uCamWorld * vec4(view.xyz / view.w, 0.0)).xyz);
  float along = dot(dir, uForward);
  float reach = dot(uCentre - uCamPos, uForward);
  if (along <= 0.05 || reach <= 0.0) return;
  vec3 right = uCamWorld[0].xyz;
  vec3 up = uCamWorld[1].xyz;
  vec3 world = uCamPos + dir * (reach / along);
  // How thirsty the paper is here: the paint runs far in some places and hardly at all in others.
  vec2 at = vec2(dot(world, right), world.y);
  float broad = texture2D(uNoise, at * 0.07 + vec2(0.0, -uTime * 0.03)).r;
  float mid = texture2D(uNoise, at * 0.21 + vec2(0.37, -uTime * 0.06)).g;
  float fibre = texture2D(uNoise, at * 0.62 + vec2(0.11, -uTime * 0.1)).b;
  float thirst = broad * 0.6 + mid * 0.4 + (mid - 0.5) * 0.7 * uDetail + (fibre - 0.5) * 0.8 * uDetail;
  float run = smoothstep(0.36, 0.7, thirst);

  // The fastest paint close by sweeps over this spot, so a wash moves on past its own border.
  vec2 drift = driftBefore(world);
  for (int i = 0; i < 4; i++) {
    float a = float(i) * 1.5707963;
    vec2 near = driftBefore(world + (right * cos(a) + up * sin(a)) * 0.35);
    if (dot(near, near) > dot(drift, drift)) drift = near;
  }
  vec3 from = world - (right * drift.x + up * (drift.y + uRise * (0.3 + run))) * uDt;
  vec4 kept = paintBefore(from);
  drift = driftBefore(from);

  // Wet paint creeps outward, thinning as it goes, and carries its freshness with it.
  float step = uSpread * (0.12 + 1.7 * run) * uDt;
  float thinning = uDt / uLife;
  kept.r -= thinning * 0.3;
  for (int i = 0; i < 8; i++) {
    float a = (float(i) + fract(uTime * 7.31)) * 0.7853982;
    // It climbs far more than it runs sideways or down, so blooms stand above the arms.
    float climb = mix(0.3, 1.0, smoothstep(0.2, -0.8, sin(a)));
    vec3 spot = from + (right * cos(a) + up * sin(a)) * step * climb;
    vec4 near = paintBefore(spot);
    near.r -= thinning;
    if (near.r <= 0.0 || near.g <= 0.0) continue;
    if (near.r > kept.r) {
      kept = vec4(near.r, max(near.g, kept.g), near.b, 0.0);
      drift = driftBefore(spot);
    } else if (near.r > kept.r - thinning * 2.0) {
      kept.g = max(kept.g, near.g);
    }
  }
  kept.g -= thinning;
  drift *= exp(-uDrag * uDt);

  vec4 stroke = texture2D(uStrokes, vUv);
  if (stroke.r > 0.01) {
    if (stroke.r >= kept.r) {
      kept.r = stroke.r;
      kept.b = stroke.g;
    }
    kept.g = 1.0;
    // However fast the swing, the paint is not flung further than it can be followed.
    drift = stroke.ba * uMomentum;
    drift /= 1.0 + length(drift) / 5.0;
  }
  if (kept.r <= 0.0 || kept.g <= 0.0) return;
  // The paper lets go in patches, the same patches from one moment to the next.
  float hold = texture2D(uNoise, at * 0.16 + 0.71).r * 0.45 + texture2D(uNoise, at * 0.45 + 0.23).g * 0.35
    + texture2D(uNoise, at * 1.3 + 0.52).b * 0.2;
  oPaint = vec4(kept.rgb, smoothstep(0.3, 0.7, hold));
  oDrift = vec4(drift, 0.0, 1.0);
}
`;

const COPY_FRAGMENT = /* glsl */ `
varying vec2 vUv;
layout(location = 0) out vec4 oPaint;
layout(location = 1) out vec4 oDrift;
uniform sampler2D uPaint;
uniform sampler2D uDrift;
void main() {
  oPaint = texture2D(uPaint, vUv);
  oDrift = texture2D(uDrift, vUv);
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uTrail;
uniform sampler2D uMask;
uniform sampler2D uNoise;
uniform vec2 uTexel;
uniform vec2 uMaskTexel;
uniform vec3 uPale;
uniform vec3 uLine;
uniform float uGlow;
uniform float uOpacity;
uniform float uLines;
uniform float uGrain;
uniform float uDissolve;
uniform float uTime;
uniform float uStrength;
uniform float uAspect;
uniform float uNear;
uniform float uFar;

float trailView(float d) {
  return -perspectiveDepthToViewZ(d, uNear, uFar);
}

/** A line where the field crosses a value, about two pixels wide whatever its slope. */
float trailLine(float field, float at, float edge) {
  float d = (field - at) / (edge * 0.95);
  return exp(-d * d);
}

/** How much of this pixel is an arm the camera can see, or Bodhi's body: neither is painted on. */
float armHere(vec2 uv) {
  float arm = 0.0;
  for (int i = 0; i < 5; i++) {
    vec2 o = i == 4 ? vec2(0.0) : vec2(mod(float(i), 2.0), floor(float(i) * 0.5)) * 2.0 - 1.0;
    vec2 at = uv + o * 0.75 * uMaskTexel;
    vec4 packed = texture2D(uMask, at);
    float sum = dot(packed, vec4(1.0));
    if (sum <= 0.0) continue;
    if (sum > 3.99) {
      arm += 0.2;
      continue;
    }
    float mine = trailView(unpackRGBAToDepth(packed));
    if (abs(mine - trailView(readDepth(at))) < 0.35) arm += 0.2;
  }
  return arm;
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  outputColor = inputColor;
  if (uStrength <= 0.0) return;
  vec2 grain = vec2(uv.x * uAspect, uv.y);
  vec4 fine = texture2D(uNoise, grain * 3.1);
  vec2 at = uv + (fine.gb - 0.5) * uTexel * 1.5;
  vec4 here = texture2D(uTrail, at);
  float wet = here.r * 2.0;
  float age = here.g * 2.0;
  float far = here.b;
  float hold = here.a * 2.0;
  float weight = here.r > 0.0 ? 2.0 : 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.7853982;
    vec4 near = texture2D(uTrail, at + vec2(cos(a), sin(a)) * uTexel * 2.0);
    wet += near.r;
    far = max(far, near.b);
    // Bare paper has no age: only painted spots count.
    if (near.r <= 0.0) continue;
    age += near.g;
    hold += near.a;
    weight += 1.0;
  }
  wet *= 0.1;
  age /= max(weight, 1.0);
  hold /= max(weight, 1.0);
  float edge = max(fwidth(wet), 1e-4);
  if (wet <= 0.01) return;
  // Always behind: never on an arm, and only on what stands further away than the arm that left it.
  float seen = trailView(depth);
  float shown = smoothstep(far + 0.1, far + 0.7, seen) * (1.0 - armHere(uv));
  if (shown <= 0.0) return;
  // Two glazes, the second only where the paint is still wet, each with a crisp border. Pigment
  // gathers at the outer one in a pair of fine lines, and in a fainter one at the inner.
  float outer = smoothstep(0.08 - edge, 0.08 + edge, wet);
  float inner = smoothstep(0.42 - edge, 0.42 + edge, wet);
  float lines = trailLine(wet, 0.08, edge) + 0.7 * trailLine(wet, 0.16, edge)
    + 0.4 * trailLine(wet, 0.42, edge);
  // Old paint goes where it lies: holes open where the paper lets go first, and what is left pales.
  float gone = 1.0 - smoothstep(0.0, 0.6, age);
  float bite = gone * 1.3 - 0.15;
  float patches = 1.0 - smoothstep(hold - 0.12, hold + 0.12, bite);
  float left = mix(1.0 - gone, patches * (1.0 - gone * gone), uDissolve);
  // Paper: hollows hold the paint, ridges stay nearly bare. And it pools unevenly as it dries.
  float paper = fine.b * 0.45 + texture2D(uNoise, grain * 7.3).a * 0.55;
  float pool = 0.7 + 0.6 * texture2D(uNoise, grain * 1.3).g;
  float cover = (outer + inner * 0.3) * uOpacity * pool * mix(1.0 - uGrain, 1.0 + uGrain, smoothstep(0.25, 0.75, paper));
  cover = clamp(cover, 0.0, 0.8) * left * shown * uStrength;
  // A glaze stains what is behind it and barely lights it: its own colour is only enough to be seen
  // against the dark.
  float under = min(dot(inputColor.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.4);
  outputColor.rgb = mix(inputColor.rgb, uPale * (uGlow + under * 5.0), cover);
  float drawn = clamp(lines * uLines, 0.0, 0.9) * left * shown * uStrength;
  outputColor.rgb = mix(outputColor.rgb, uLine * (uGlow * 1.6 + under * 5.0), drawn);
}
`;

/** Brush strokes a frame at most, and how many of them one arm's fastest move is cut into. */
const MAX_STROKES = 1024;
const MAX_STEPS = 16;

/** What the trail needs of an arm (BodhiArmRig has it): its bones past the nexus paint. */
export interface TrailSource {
  readonly root: THREE.Object3D;
  /** The chain from root to palm. The radius is in the bone's own scale. */
  readonly body: ReadonlyArray<{
    readonly bone: THREE.Object3D;
    readonly capsule: { readonly radius: number };
    readonly sHead: number;
  }>;
  readonly nexus: { limit: { value: number } };
  /** On its way back from an attack: it leaves no paint. */
  readonly returning: boolean;
}

interface TrailJoint {
  readonly bone: THREE.Object3D;
  readonly sHead: number;
  readonly radius: number;
  /** World position and radius, this frame and last. */
  readonly now: THREE.Vector4;
  readonly was: THREE.Vector4;
  /** Metres a second, evened out over a few frames. */
  readonly speed: THREE.Vector3;
  ink: number;
  /** Not seen last frame: it has no path yet. */
  fresh: boolean;
  readonly palm: boolean;
  /** Past the palm, in line with the arm. */
  readonly beyond: boolean;
}

interface TrailArm {
  readonly source: TrailSource;
  readonly joints: readonly TrailJoint[];
  /** Back from an attack: its paint comes back slowly. */
  recovering: boolean;
}

function createStrokeMesh(): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  for (const [name, size] of [
    ['aFrom', 4],
    ['aTo', 4],
    ['aInk', 2],
    ['aFromSpeed', 3],
    ['aToSpeed', 3],
  ] as const) {
    const part = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STROKES * size), size);
    part.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, part);
  }
  const material = new THREE.ShaderMaterial({
    name: 'SpectralTrailStroke',
    vertexShader: STROKE_VERTEX,
    fragmentShader: STROKE_FRAGMENT,
    side: THREE.DoubleSide,
    uniforms: { uReach: { value: 1 } },
    blending: THREE.NoBlending,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

/** One arm mesh and the material that draws its silhouette. */
interface TrailMesh {
  readonly mesh: THREE.Mesh;
  readonly mask: THREE.Material;
}

function createMemory(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
    count: 2,
  });
}

/** The numbers of SPECTRAL_TRAIL, which can be changed while the game runs. */
export type TrailSettings = { -readonly [K in keyof typeof SPECTRAL_TRAIL]: number };

export class SpectralTrailEffect extends Effect {
  readonly settings: TrailSettings = { ...SPECTRAL_TRAIL };
  private readonly size = new THREE.Vector2(1, 1);
  private readonly meshes: TrailMesh[] = [];
  private readonly mask: THREE.WebGLRenderTarget;
  private readonly strokes: THREE.WebGLRenderTarget;
  private readonly arms: TrailArm[] = [];
  private readonly strokeScene = new THREE.Scene();
  private readonly strokeMesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private memory: THREE.WebGLRenderTarget;
  private previous: THREE.WebGLRenderTarget;
  private readonly material: THREE.ShaderMaterial;
  private readonly white = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false });
  private readonly quad: FullScreenQuad;
  private readonly copy: THREE.ShaderMaterial;
  private readonly noise: THREE.DataTexture;
  private readonly prevViewProj = new THREE.Matrix4();
  private readonly viewProj = new THREE.Matrix4();
  private readonly lineSize = new THREE.Vector2(1, 1);
  private readonly centre = new THREE.Vector3(
    BODHI.position.x,
    BODHI.topArmHeight / 2,
    BODHI.position.z,
  );
  private readonly eye = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly line = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly mixed = new THREE.Vector4();
  private readonly maskTexel = new THREE.Vector2(1, 1);
  private readonly clearColour = new THREE.Color();
  private pending = 0;
  private time = 0;
  /** False until a frame has been remembered, and after a reset: nothing old may show. */
  private started = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
  ) {
    const noise = new THREE.DataTexture(buildNoiseData(), 256, 256, THREE.RGBAFormat);
    noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
    noise.magFilter = THREE.LinearFilter;
    noise.minFilter = THREE.LinearFilter;
    noise.needsUpdate = true;
    super('SpectralTrailEffect', FRAGMENT, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, THREE.Uniform>([
        ['uTrail', new THREE.Uniform(null)],
        ['uNoise', new THREE.Uniform(noise)],
        ['uTexel', new THREE.Uniform(new THREE.Vector2(1, 1))],
        ['uMask', new THREE.Uniform(null)],
        ['uMaskTexel', new THREE.Uniform(new THREE.Vector2(1, 1))],
        ['uPale', new THREE.Uniform(new THREE.Color(SPECTRAL_TRAIL.paleColour))],
        ['uLine', new THREE.Uniform(new THREE.Color(SPECTRAL_TRAIL.lineColour))],
        ['uOpacity', new THREE.Uniform(SPECTRAL_TRAIL.opacity as number)],
        ['uLines', new THREE.Uniform(SPECTRAL_TRAIL.lines as number)],
        ['uGrain', new THREE.Uniform(SPECTRAL_TRAIL.grain as number)],
        ['uDissolve', new THREE.Uniform(SPECTRAL_TRAIL.dissolve as number)],
        ['uGlow', new THREE.Uniform(SPECTRAL_TRAIL.glow as number)],
        ['uTime', new THREE.Uniform(0)],
        ['uStrength', new THREE.Uniform(SPECTRAL_TRAIL.strength as number)],
        ['uAspect', new THREE.Uniform(1)],
        ['uNear', new THREE.Uniform(camera.near)],
        ['uFar', new THREE.Uniform(camera.far)],
      ]),
    });
    this.noise = noise;
    this.mask = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
    this.strokes = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.memory = createMemory(1, 1);
    this.previous = createMemory(1, 1);
    this.material = new THREE.ShaderMaterial({
      name: 'SpectralTrailMemory',
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: MEMORY_FRAGMENT,
      uniforms: {
        uStrokes: { value: this.strokes.texture },
        uPaint: { value: null },
        uDrift: { value: null },
        uMomentum: { value: SPECTRAL_TRAIL.momentum },
        uDrag: { value: SPECTRAL_TRAIL.drag },
        uNoise: { value: noise },
        uProjInv: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uPrevViewProj: { value: this.prevViewProj },
        uCentre: { value: this.centre },
        uForward: { value: new THREE.Vector3() },
        uTime: { value: 0 },
        uDt: { value: 0 },
        uLife: { value: SPECTRAL_TRAIL.life },
        uRise: { value: SPECTRAL_TRAIL.rise },
        uSpread: { value: SPECTRAL_TRAIL.spread },
        uDetail: { value: SPECTRAL_TRAIL.detail },
      },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      toneMapped: false,
    });
    this.copy = new THREE.ShaderMaterial({
      name: 'SpectralTrailCopy',
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: COPY_FRAGMENT,
      uniforms: { uPaint: { value: null }, uDrift: { value: null } },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      toneMapped: false,
    });
    this.strokeMesh = createStrokeMesh();
    this.strokeScene.add(this.strokeMesh);
    this.quad = new FullScreenQuad(this.material);
  }

  /** Adds an arm: its bones paint, and its skin meshes are kept clear of paint. */
  track(source: TrailSource): void {
    source.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj.name.startsWith('eye_')) return;
      const mask = obj.customDepthMaterial;
      if (!mask) return;
      obj.layers.enable(TRAIL_LAYER);
      this.meshes.push({ mesh: obj, mask });
    });
    const last = source.body.length - 1;
    // Every third bone is enough to follow the arm's curve; the last is the palm.
    const joints = source.body
      .filter((_, i) => (last - i) % 3 === 0)
      .map(({ bone, capsule, sHead }, i, all) => ({
        bone,
        sHead,
        radius: capsule.radius,
        palm: i === all.length - 1,
        now: new THREE.Vector4(),
        was: new THREE.Vector4(),
        speed: new THREE.Vector3(),
        ink: 0,
        fresh: true,
        beyond: false,
      }));
    // One more past the palm, so paint comes off the fingers too.
    const palm = joints.at(-1);
    if (palm)
      joints.push({
        ...palm,
        now: new THREE.Vector4(),
        was: new THREE.Vector4(),
        speed: new THREE.Vector3(),
        beyond: true,
      });
    this.arms.push({ source, joints, recovering: false });
  }

  /** Keeps the paint off everything under `root` (Bodhi's body). It leaves no trail itself. */
  shield(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.layers.enable(TRAIL_LAYER);
      this.meshes.push({ mesh: obj, mask: this.white });
    });
  }

  /** Lets `dt` seconds of the trail's life pass at the next draw. */
  advance(dt: number): void {
    this.pending = Math.min(this.pending + Math.max(0, dt), 0.1);
  }

  /** Forgets everything, for a cut to another view or a new game. */
  reset(): void {
    this.started = false;
  }

  get strength(): number {
    return this.uniform<number>('uStrength').value;
  }

  set strength(value: number) {
    this.uniform<number>('uStrength').value = Math.max(0, value);
  }

  private uniform<T>(name: string): THREE.Uniform<T> {
    const uniform = this.uniforms.get(name);
    if (!uniform) throw new Error(`missing trail uniform ${name}`);
    return uniform as THREE.Uniform<T>;
  }

  override update(renderer: THREE.WebGLRenderer): void {
    const { material, camera } = this;
    const u = material.uniforms as Record<string, THREE.IUniform>;
    if (this.strength <= 0) return;
    camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.fitMemory(renderer);
    if (!this.started) {
      // Start from an empty memory, seen from here.
      this.prevViewProj.copy(this.viewProj);
      renderer.getClearColor(this.clearColour);
      const alpha = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);
      for (const target of [this.memory, this.previous]) {
        renderer.setRenderTarget(target);
        renderer.clear();
      }
      renderer.setClearColor(this.clearColour, alpha);
      this.started = true;
    }
    this.time += this.pending;
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    this.drawMask(renderer);
    this.drawStrokes(renderer);
    [this.memory, this.previous] = [this.previous, this.memory];
    const set = (name: string, value: unknown): void => {
      const uniform = u[name];
      if (uniform) uniform.value = value;
    };
    set('uPaint', this.previous.textures[0]);
    set('uDrift', this.previous.textures[1]);
    const { settings } = this;
    const { speed } = settings;
    set('uDt', this.pending);
    set('uLife', settings.life / speed);
    set('uSpread', settings.spread * speed);
    set('uRise', settings.rise * speed);
    set('uDetail', settings.detail);
    set('uMomentum', settings.momentum);
    set('uDrag', settings.drag);
    this.uniform('uDissolve').value = settings.dissolve;
    this.uniform('uGlow').value = settings.glow;
    this.uniform('uOpacity').value = settings.opacity;
    this.uniform('uLines').value = settings.lines;
    this.uniform('uGrain').value = settings.grain;
    set('uTime', this.time);
    (u.uProjInv?.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (u.uCamWorld?.value as THREE.Matrix4).copy(camera.matrixWorld);
    (u.uCamPos?.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(u.uForward?.value as THREE.Vector3);
    renderer.setRenderTarget(this.memory);
    this.quad.render(renderer);
    this.uniform('uTrail').value = this.memory.textures[0];
    this.uniform('uMask').value = this.mask.texture;
    this.uniform<THREE.Vector2>('uMaskTexel').value.copy(this.maskTexel);
    // Finer borders from further away.
    const away = this.eye.setFromMatrixPosition(camera.matrixWorld).distanceTo(this.centre);
    const near = THREE.MathUtils.clamp(this.settings.lineDistance / away, 0.4, 1.3);
    this.uniform<THREE.Vector2>('uTexel').value.copy(this.lineSize).multiplyScalar(near);
    this.uniform('uTime').value = this.time;
    this.uniform('uAspect').value = camera.aspect;
    this.prevViewProj.copy(this.viewProj);
    this.pending = 0;
  }

  /** Gives the memory its new size after a resize, redrawing the trail into it. */
  private fitMemory(renderer: THREE.WebGLRenderer): void {
    const share = this.settings.resolution;
    const x = Math.max(1, Math.ceil(this.size.x * share));
    const y = Math.max(1, Math.ceil(this.size.y * share));
    if (this.memory.width === x && this.memory.height === y) return;
    const memory = createMemory(x, y);
    const { uPaint, uDrift } = this.copy.uniforms;
    if (uPaint) uPaint.value = this.memory.textures[0];
    if (uDrift) uDrift.value = this.memory.textures[1];
    this.quad.material = this.copy;
    renderer.setRenderTarget(memory);
    this.quad.render(renderer);
    this.quad.material = this.material;
    this.memory.dispose();
    this.memory = memory;
    this.previous.setSize(x, y);
    this.strokes.setSize(x, y);
  }

  /** Paints the path of every arm since the last frame. */
  private drawStrokes(renderer: THREE.WebGLRenderer): void {
    const dt = this.pending;
    const { settings } = this;
    const { geometry } = this.strokeMesh;
    const attribute = (name: string): THREE.InstancedBufferAttribute =>
      geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
    const from = attribute('aFrom');
    const to = attribute('aTo');
    const ink = attribute('aInk');
    let count = 0;
    const fromSpeed = attribute('aFromSpeed');
    const toSpeed = attribute('aToSpeed');
    const reach = this.strokeMesh.material.uniforms.uReach;
    if (reach) {
      this.camera.getWorldDirection(this.line);
      reach.value = this.point.copy(this.centre).sub(this.eye).dot(this.line);
    }
    for (const arm of this.arms) {
      const { source, joints } = arm;
      if (source.returning) arm.recovering = true;
      const whole = 1 - (dissolveOf(source.root)?.uDissolve.value ?? 0);
      const out = source.root.visible
        ? joints.filter(({ sHead }) => source.nexus.limit.value - sHead > 0)
        : [];
      let moved = 0;
      let thinnest = Infinity;
      let before: TrailJoint | undefined;
      for (const joint of joints) {
        if (!out.includes(joint)) {
          joint.fresh = true;
          continue;
        }
        joint.was.copy(joint.now);
        // A swing opens the brush: a fast arm throws paint wide of itself, where it can be seen.
        const swing = settings.swing * Math.min(1, joint.speed.length() / settings.swingSpeed);
        const width = (joint.palm ? settings.palmWidth : settings.armWidth) + swing;
        const size = this.scale.setFromMatrixScale(joint.bone.matrixWorld).x * joint.radius * width;
        this.point.setFromMatrixPosition(joint.bone.matrixWorld);
        if (joint.beyond && before) {
          // From the joint before the palm, through the palm.
          this.line.set(before.now.x, before.now.y, before.now.z).sub(this.point).normalize();
          this.point.addScaledVector(this.line, -settings.fingerReach);
        }
        if (joint.sHead !== joints.at(-1)?.sHead) before = joint;
        joint.now.set(this.point.x, this.point.y, this.point.z, size);
        if (joint.fresh || !this.started) {
          joint.was.copy(joint.now);
          joint.speed.set(0, 0, 0);
        }
        joint.fresh = false;
        const { now, was } = joint;
        const far = Math.hypot(now.x - was.x, now.y - was.y, now.z - was.z);
        moved = Math.max(moved, far);
        if (!joint.palm) thinnest = Math.min(thinnest, size);
        // A still arm gives little paint, a moving one more, easing between the two.
        if (dt > 0) {
          const pace = Math.min(1, far / dt / settings.fullSpeed);
          const want = source.returning ? 0 : settings.stillInk + (1 - settings.stillInk) * pace;
          // Gone quickly as the arm turns back, and back slowly once it is home.
          const rate = arm.recovering && !source.returning ? 1.2 : 16;
          joint.ink += (want - joint.ink) * (1 - Math.exp(-dt * rate));
          this.line.set(now.x - was.x, now.y - was.y, now.z - was.z).divideScalar(dt);
          joint.speed.lerp(this.line, 1 - Math.exp(-dt * 25));
        }
      }
      if (!source.returning && (out.at(-1)?.ink ?? 0) > settings.stillInk * 0.9)
        arm.recovering = false;
      if (whole <= 0) continue;
      // Close enough together that the stroke has no gaps or ridges.
      const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(moved / (thinnest * 0.4))));
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        for (let i = 1; i < out.length && count < MAX_STROKES; i++) {
          const a = out[i - 1];
          const b = out[i];
          if (!a || !b) continue;
          this.mixed.lerpVectors(a.was, a.now, t).toArray(from.array, count * 4);
          this.mixed.lerpVectors(b.was, b.now, t).toArray(to.array, count * 4);
          ink.setXY(count, a.ink * whole, b.ink * whole);
          a.speed.toArray(fromSpeed.array, count * 3);
          b.speed.toArray(toSpeed.array, count * 3);
          count += 1;
        }
      }
    }
    geometry.instanceCount = count;
    for (const part of [from, to, ink, fromSpeed, toSpeed]) part.needsUpdate = true;
    renderer.getClearColor(this.clearColour);
    const alpha = renderer.getClearAlpha();
    const { autoClear } = renderer;
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.strokes);
    renderer.clear();
    if (count > 0) renderer.render(this.strokeScene, this.camera);
    renderer.setClearColor(this.clearColour, alpha);
    renderer.autoClear = autoClear;
  }

  /** The arms and the body alone, on black: arms as packed depth, the body solid white. */
  private drawMask(renderer: THREE.WebGLRenderer): void {
    const { scene, camera, meshes } = this;
    const saved = {
      materials: meshes.map(({ mesh }) => mesh.material),
      background: scene.background,
      layers: camera.layers.mask,
      shadows: renderer.shadowMap.autoUpdate,
      matrices: scene.matrixWorldAutoUpdate,
      autoClear: renderer.autoClear,
      alpha: renderer.getClearAlpha(),
    };
    renderer.getClearColor(this.clearColour);
    for (const { mesh, mask } of meshes) {
      mesh.material = mask;
      // The shadow pass turns its materials inside out (and sets this again for itself each time).
      mask.side = THREE.FrontSide;
    }
    scene.background = null;
    scene.matrixWorldAutoUpdate = false;
    camera.layers.set(TRAIL_LAYER);
    renderer.shadowMap.autoUpdate = false;
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.mask);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setClearColor(this.clearColour, saved.alpha);
    renderer.autoClear = saved.autoClear;
    renderer.shadowMap.autoUpdate = saved.shadows;
    camera.layers.mask = saved.layers;
    scene.matrixWorldAutoUpdate = saved.matrices;
    scene.background = saved.background;
    meshes.forEach(({ mesh }, i) => {
      const material = saved.materials[i];
      if (material) mesh.material = material;
    });
  }

  override setSize(width: number, height: number): void {
    this.size.set(width, height);
    this.mask.setSize(Math.max(1, width), Math.max(1, height));
    this.maskTexel.set(1 / this.mask.width, 1 / this.mask.height);
    const step = this.settings.lineStep;
    this.lineSize.set((step * height) / Math.max(1, width), step);
  }

  override dispose(): void {
    for (const target of [this.mask, this.strokes, this.memory, this.previous]) target.dispose();
    this.strokeMesh.geometry.dispose();
    this.strokeMesh.material.dispose();
    this.material.dispose();
    this.copy.dispose();
    this.white.dispose();
    this.quad.dispose();
    this.noise.dispose();
    super.dispose();
  }
}
