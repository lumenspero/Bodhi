import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import { VORTEX } from '../game/config';
import { buildNoiseData } from './surface-variety';

/** The most vortices the orb can have. */
export const MAX_DRIVERS = 12;

/**
 * The vortex: an orb of wet watercolour that hides Bodhi while he is brought back, then bursts.
 * Painted like the watercolour behind his arms (two glazes with crisp borders, fine contour lines,
 * paper grain, drying in patches), but in three dimensions, in one full-screen pass:
 *
 * - Shells: one inside the other, one per vortex, each streaked around its own axis. A ray meets them
 *   in order, so the orb needs no marching and no sorting. After the burst they fly outward, past
 *   the camera, thinning.
 * - Rings: a spiral in the plane of each vortex, reaching out past the orb.
 * - Core: a solid middle, so nothing shows through.
 * - Flood: paint running out from the orb over whatever the camera sees (from its depth), so it
 *   follows the floor, the walls and the figures, and dries from the middle outward.
 */
const FRAGMENT = /* glsl */ `
uniform sampler2D uNoise;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform float uNear;
uniform float uFar;
uniform float uPixel;
uniform float uAspect;
uniform vec3 uCentre;
uniform float uRadius;
uniform int uCount;
uniform vec3 uAxis[MAX_DRIVERS];
uniform vec3 uSide[MAX_DRIVERS];
uniform float uPhase[MAX_DRIVERS];
uniform float uShell[MAX_DRIVERS];
uniform vec3 uPale;
uniform vec3 uLine;
uniform float uBand;
uniform float uTwist;
uniform float uStreaks;
uniform float uRings;
uniform float uWinding;
uniform float uCoverage;
uniform float uOpacity;
uniform float uGlow;
uniform float uLines;
uniform float uGrain;
uniform float uFray;
uniform float uCore;
uniform float uCoreRadius;
uniform float uAge;
uniform float uFlood;
uniform float uFloodReach;
uniform float uFloodOpacity;
uniform float uLobes;
uniform float uDry;
uniform float uDissolve;
uniform float uFlash;

// The top level, always: a loop that ends early cannot work out which level a read would need.
vec4 noiseAt(vec2 at) {
  return textureLod(uNoise, at, 0.0);
}

/** A line where the field crosses a value. */
float contour(float field, float at, float edge) {
  float d = (field - at) / edge;
  return exp(-d * d);
}

/** What is left of paint this dry: it goes in patches where the paper lets go first. */
float remains(float age, float hold) {
  float patches = 1.0 - smoothstep(hold - 0.1, hold + 0.1, age * 1.25 - 0.12);
  return mix(1.0 - age, patches * (1.0 - age * age), uDissolve);
}

/** Lays paint of thickness 'wet' (its border is at 0) behind what is already there. */
void lay(inout vec3 rgb, inout float open, float wet, float edge, float left, float shade, vec2 paper) {
  if (left <= 0.003 || wet < -edge * 2.0) return;
  float outer = smoothstep(-edge, edge, wet);
  float inner = smoothstep(0.13 - edge, 0.13 + edge, wet);
  float cover = (outer * 0.62 + inner * 0.38) * uOpacity * paper.x * left;
  float lines = contour(wet, 0.0, edge) + 0.6 * contour(wet, 0.045, edge) + 0.45 * contour(wet, 0.13, edge);
  float drawn = clamp(lines * uLines, 0.0, 0.95) * left;
  rgb += open * drawn * uLine * uGlow * (0.7 + 1.5 * shade + 2.0 * uFlash);
  open *= 1.0 - drawn;
  cover = clamp(cover, 0.0, 0.96);
  rgb += open * cover * uPale * uGlow * shade * (0.35 + 0.65 * inner) * paper.y;
  open *= 1.0 - cover;
}

/** The streaks at a point 'q' of a unit shell. Gives the paint's thickness and, in y, its hold. */
vec2 streaks(vec3 q, int i, float carve) {
  vec3 axis = uAxis[i];
  vec3 side = uSide[i];
  float seed = float(i) * 0.317;
  float lat = dot(q, axis);
  float lon = atan(dot(q, cross(axis, side)), dot(q, side)) * 0.15915494;
  vec4 broad = noiseAt(vec2(lon - uPhase[i] * 0.6, lat * 0.22 + seed * 1.7));
  vec2 at = vec2(lon - uPhase[i] + uTwist * lat, lat * 0.42 * uStreaks + seed);
  at.y += (broad.r - 0.5) * 0.3 * uFray;
  vec4 mid = noiseAt(at);
  vec4 fine = noiseAt(vec2(at.x * 2.0, at.y * 2.6) + 0.37);
  float n = mid.r * 0.62 + fine.g * 0.24 + broad.b * 0.14;
  float off = smoothstep(uBand, uBand + 0.45, abs(lat)) * 0.55;
  return vec2(n - (1.0 - uCoverage) - off - carve, mid.a * 0.6 + fine.b * 0.4);
}

/** The orb's paint on this ray, in front of 'reach'. Adds to rgb, and leaves in 'open' what shows through. */
void orb(vec3 dir, float reach, vec2 paper, inout vec3 rgb, inout float open) {
  vec3 to = uCentre - uCamPos;
  float mid = dot(to, dir);
  float miss = sqrt(max(0.0, dot(to, to) - mid * mid));
  // The border is bitten into lobes, so the orb is not a circle.
  vec3 out3 = normalize(uCamPos + dir * mid - uCentre + vec3(1e-4));
  float bite = noiseAt(out3.xy * 0.33 + out3.z * 0.21 + uPhase[0] * 0.35).g * 0.65
    + noiseAt(out3.yx * 0.8 - out3.z * 0.4 - uPhase[0] * 0.5).b * 0.35;

  // Rings: those in front first.
  for (int pass = 0; pass < 2; pass++) {
    if (pass == 1) {
      // Shells, near side, from the outermost in.
      for (int i = uCount - 1; i >= 0; i--) {
        float r = uRadius * uShell[i];
        if (miss >= r) continue;
        float t = mid - sqrt(r * r - miss * miss);
        if (t <= 0.1 || t >= reach) continue;
        vec3 q = (uCamPos + dir * t - uCentre) / r;
        float limb = miss / r;
        float carve = smoothstep(1.0 - 0.32 * uFray * bite - 0.02, 1.0, limb) * 0.6;
        vec2 paint = streaks(q, i, carve);
        float edge = clamp(uPixel * t / r * 3.2, 0.006, 0.06);
        // Rounded: lit from above, the lower side and the deeper layers darker.
        float deep = uCount > 1 ? float(i) / float(uCount - 1) : 1.0;
        float shade = (0.25 + 0.75 * smoothstep(-0.9, 0.9, q.y)) * (0.45 + 0.55 * deep) + uFlash * 0.35;
        lay(rgb, open, paint.x, edge, remains(uAge, paint.y), shade, paper);
        if (open < 0.02) return;
      }
      // The solid middle.
      float r = uRadius * uCoreRadius;
      if (uCore > 0.0 && miss < r) {
        float t = mid - sqrt(r * r - miss * miss);
        if (t < reach) {
          vec3 q = (uCamPos + dir * max(t, 0.1) - uCentre) / r;
          float limb = miss / r;
          float solid = 1.0 - smoothstep(0.0, 0.03, limb - (1.0 - 0.14 * uFray * bite));
          vec2 deep = streaks(q, 0, -0.1);
          vec3 tint = uPale * uGlow * (0.05 + 0.16 * smoothstep(-0.1, 0.3, deep.x) + uFlash * 1.2);
          rgb += open * solid * uCore * tint * (0.7 + 0.4 * q.y);
          open *= 1.0 - solid * uCore;
          if (open < 0.02) return;
        }
      }
      // Shells, far side, from the innermost out.
      for (int i = 0; i < uCount; i++) {
        float r = uRadius * uShell[i];
        if (miss >= r) continue;
        float t = mid + sqrt(r * r - miss * miss);
        if (t <= 0.1 || t >= reach) continue;
        vec3 q = (uCamPos + dir * t - uCentre) / r;
        float limb = miss / r;
        float carve = smoothstep(1.0 - 0.32 * uFray * bite - 0.02, 1.0, limb) * 0.6;
        vec2 paint = streaks(q, i, carve);
        float edge = clamp(uPixel * t / r * 3.2, 0.006, 0.06);
        lay(rgb, open, paint.x, edge, remains(uAge, paint.y), 0.3 + 0.2 * q.y + uFlash * 0.4, paper);
        if (open < 0.02) return;
      }
    }
    if (uRings <= 1.01) continue;
    for (int i = 0; i < uCount; i++) {
      vec3 axis = uAxis[i];
      float tilt = dot(dir, axis);
      if (abs(tilt) < 0.08) continue;
      float t = dot(to, axis) / tilt;
      bool near = t < mid;
      if (near != (pass == 0) || t <= 0.1 || t >= reach) continue;
      vec3 p = (uCamPos + dir * t - uCentre) / uRadius;
      float far = length(p) / max(uShell[i], 0.01);
      // Only outside the orb: what is inside is the shells' to paint.
      float skirt = length(p) / uShell[uCount - 1];
      if (skirt < 0.97 || far > uRings) continue;
      float lon = atan(dot(p, cross(axis, uSide[i])), dot(p, uSide[i])) * 0.15915494;
      float turn = lon - uPhase[i] * 1.5 + uWinding * log(far) * 1.6;
      vec4 mid4 = noiseAt(vec2(turn, far * 0.24 * uStreaks + float(i) * 0.41));
      vec4 fine = noiseAt(vec2(turn * 2.0, far * 0.7 * uStreaks) + 0.19);
      float out1 = (far - 0.7) / (uRings - 0.7);
      float n = mid4.g * 0.7 + fine.r * 0.3 - (1.0 - uCoverage) - 0.02 - 0.42 * out1 * out1;
      float edge = clamp(uPixel * t / uRadius * 3.0 / max(abs(tilt), 0.25), 0.006, 0.07);
      float shade = 0.6 - 0.3 * clamp((t - mid) / uRadius, -1.0, 1.0) + uFlash * 0.5;
      float left = remains(uAge, mid4.a) * smoothstep(0.08, 0.3, abs(tilt)) * smoothstep(0.97, 1.05, skirt);
      lay(rgb, open, n, edge, left, shade, paper);
      if (open < 0.02) return;
    }
  }
}

/** The flood where the camera sees a surface, at 'world'. */
vec3 flooded(vec3 colour, vec3 world, float far, vec2 paper) {
  // The paper lies flat on whatever faces the camera here: floor, back wall or side wall.
  vec3 facing = abs(cross(dFdx(world), dFdy(world)));
  vec2 at = facing.y > max(facing.x, facing.z) ? world.xz : facing.z > facing.x ? world.xy : world.zy;
  float d = length(world - uCentre);
  colour += colour * uPale * uFlash * 26.0 / (1.0 + d * d * 0.03);
  if (uFlood <= 0.0 || d > uFloodReach * 1.6) return colour;
  // How far the paper lets it run here: far in some places, hardly at all in others.
  float thirst = noiseAt(at * 0.03).r * 0.55 + noiseAt(at * 0.085 + 0.37).g * 0.3
    + noiseAt(at * 0.24 + 0.11).b * 0.15;
  float front = uFlood * uFloodReach * (1.0 + (thirst - 0.5) * 2.0 * uLobes);
  float wet = (front - d) / (2.0 + 0.12 * uFloodReach);
  float edge = clamp(uPixel * far * 0.5, 0.004, 0.05);
  if (wet < -edge * 2.0) return colour;
  // Dry from the middle out, in patches.
  float age = clamp(uDry * 1.7 - 0.7 * clamp(d / uFloodReach, 0.0, 1.0), 0.0, 1.0);
  float hold = noiseAt(at * 0.11 + 0.71).r * 0.55 + noiseAt(at * 0.31 + 0.23).g * 0.45;
  float left = remains(age, hold);
  float outer = smoothstep(-edge, edge, wet);
  float inner = smoothstep(0.3 - edge, 0.3 + edge, wet + (thirst - 0.5) * 0.5);
  float lines = contour(wet, 0.0, edge * 1.6) + 0.6 * contour(wet, 0.1, edge * 1.6);
  // Where it is letting go, pigment gathers at the edge of each hole.
  lines += 0.6 * contour(age * 1.25 - 0.12, hold - 0.06, 0.03) * step(0.01, age);
  float under = min(dot(colour, vec3(0.2126, 0.7152, 0.0722)), 0.4);
  float cover = clamp((outer * 0.8 + inner * 0.2) * uFloodOpacity * paper.x, 0.0, 0.95) * left;
  colour = mix(colour, uPale * (uGlow * 0.12 + under * 3.0), cover);
  float drawn = clamp(lines * uLines, 0.0, 0.9) * left * outer;
  return mix(colour, uLine * (uGlow * 0.9 + under * 3.5), drawn);
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  vec4 view = uProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize(view.xyz / view.w);
  vec3 dir = (uCamWorld * vec4(ray, 0.0)).xyz;
  float reach = perspectiveDepthToViewZ(depth, uNear, uFar) / ray.z;
  vec2 sheet = vec2(uv.x * uAspect, uv.y);
  vec4 tooth = noiseAt(sheet * 3.1);
  float grain = tooth.b * 0.45 + noiseAt(sheet * 7.3).a * 0.55;
  // How much of the paper takes paint, and how it pools.
  vec2 paper = vec2(mix(1.0 - uGrain, 1.0 + uGrain * 0.6, smoothstep(0.25, 0.75, grain)),
    0.6 + 0.8 * noiseAt(sheet * 1.3).g);
  vec3 behind = flooded(inputColor.rgb, uCamPos + dir * reach, reach, paper);
  vec3 rgb = vec3(0.0);
  float open = 1.0;
  if (uRadius > 0.01 && uAge < 1.0) orb(dir, reach, paper, rgb, open);
  outputColor = vec4(rgb + behind * open, inputColor.a);
}
`;

/** The numbers of VORTEX, which can be changed while it runs. */
export type VortexSettings = { -readonly [K in keyof typeof VORTEX]: number };

/** What the orb is doing now. */
export interface VortexState {
  centre: THREE.Vector3;
  /** Metres. */
  radius: number;
  /** How solid the middle is, 0 to 1. */
  core: number;
  /** Turns wound so far, at VORTEX.spin 1 (see `turnsAt`), and seconds, for the axes' wander. */
  turns: number;
  seconds: number;
  /** Since the burst: how far the shells have flown, and how dry they are (0 to 1). */
  flown: number;
  age: number;
  flood: number;
  dry: number;
  flash: number;
}

/**
 * How far the orb has turned, `seconds` in, if it speeds up evenly from 1 to `windUp` over `winding`
 * seconds and coasts on after.
 */
export function turnsAt(seconds: number, winding: number, windUp: number): number {
  const t = Math.min(seconds, winding);
  const rising = t + ((windUp - 1) * t * t) / (2 * Math.max(1e-6, winding));
  return rising + Math.max(0, seconds - winding) * windUp;
}

/** Vortex `i` of `count`: its axis (unit), and its speed against the others (negative: the other way). */
export function vortexDriver(
  i: number,
  count: number,
  s: Pick<VortexSettings, 'tilt' | 'wander' | 'variety' | 'counter'>,
  seconds: number,
  axis: THREE.Vector3,
): number {
  // Spread evenly over half a ball (an axis and its opposite are the same plane).
  const golden = i * 2.399963;
  const lean = Math.acos(1 - (i + 0.5) / count) * s.tilt;
  const drift = seconds * s.wander * (0.6 + 0.3 * (i % 3));
  const angle = golden + drift;
  axis.set(Math.sin(lean) * Math.cos(angle), Math.cos(lean), Math.sin(lean) * Math.sin(angle));
  const pace = 1 + s.variety * (((i * 0.618034) % 1) * 2 - 1) * 0.8;
  // Those that turn the other way are spread through the stack.
  const against = (i * 0.381966 + 0.5) % 1 < s.counter;
  return against ? -pace : pace;
}

export class VortexEffect extends Effect {
  readonly settings: VortexSettings = { ...VORTEX };
  private readonly noise: THREE.DataTexture;
  private readonly axes = Array.from({ length: MAX_DRIVERS }, () => new THREE.Vector3(0, 1, 0));
  private readonly sides = Array.from({ length: MAX_DRIVERS }, () => new THREE.Vector3(1, 0, 0));
  private readonly phases = new Array<number>(MAX_DRIVERS).fill(0);
  private readonly shells = new Array<number>(MAX_DRIVERS).fill(1);
  private height = 1;

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    const noise = new THREE.DataTexture(buildNoiseData(), 256, 256, THREE.RGBAFormat);
    noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
    noise.magFilter = THREE.LinearFilter;
    noise.minFilter = THREE.LinearFilter;
    noise.needsUpdate = true;
    const numbers = [
      'uNear uFar uPixel uAspect uRadius uCount uBand uTwist uStreaks uRings uWinding uCoverage',
      'uOpacity uGlow uLines uGrain uFray uCore uCoreRadius uAge uFlood uFloodReach uFloodOpacity',
      'uLobes uDry uDissolve uFlash',
    ]
      .join(' ')
      .split(' ')
      .map((name): [string, THREE.Uniform] => [name, new THREE.Uniform(0)]);
    super('VortexEffect', FRAGMENT, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.NORMAL,
      defines: new Map([['MAX_DRIVERS', String(MAX_DRIVERS)]]),
      uniforms: new Map<string, THREE.Uniform>([
        ...numbers,
        ['uNoise', new THREE.Uniform(noise)],
        ['uProjInv', new THREE.Uniform(new THREE.Matrix4())],
        ['uCamWorld', new THREE.Uniform(new THREE.Matrix4())],
        ['uCamPos', new THREE.Uniform(new THREE.Vector3())],
        ['uCentre', new THREE.Uniform(new THREE.Vector3())],
        ['uAxis', new THREE.Uniform(null)],
        ['uSide', new THREE.Uniform(null)],
        ['uPhase', new THREE.Uniform(null)],
        ['uShell', new THREE.Uniform(null)],
        ['uPale', new THREE.Uniform(new THREE.Color(VORTEX.paleColour))],
        ['uLine', new THREE.Uniform(new THREE.Color(VORTEX.lineColour))],
      ]),
    });
    this.noise = noise;
    this.uniform('uAxis').value = this.axes;
    this.uniform('uSide').value = this.sides;
    this.uniform('uPhase').value = this.phases;
    this.uniform('uShell').value = this.shells;
  }

  private uniform<T>(name: string): THREE.Uniform<T> {
    const uniform = this.uniforms.get(name);
    if (!uniform) throw new Error(`missing vortex uniform ${name}`);
    return uniform as THREE.Uniform<T>;
  }

  /** Sets the orb for the next frame. */
  pose(state: VortexState): void {
    const { settings: s } = this;
    const count = Math.min(MAX_DRIVERS, Math.max(1, Math.round(s.drivers)));
    for (let i = 0; i < count; i++) {
      const axis = this.axes[i];
      const side = this.sides[i];
      if (!axis || !side) continue;
      const pace = vortexDriver(i, count, s, state.seconds, axis);
      // Any direction square to the axis: the wander turns it, so take it from a fixed one.
      side.set(0.36, 0.48, 0.8).addScaledVector(axis, -side.dot(axis)).normalize();
      this.phases[i] = i * 0.371 + state.turns * s.spin * pace;
      const place = count > 1 ? i / (count - 1) : 1;
      // Outer shells fly further, so the stack opens up as it goes.
      this.shells[i] = 1 - s.depth * (1 - place) + state.flown * s.fling * (0.35 + 0.65 * place);
    }
    const set = (name: string, value: number): void => {
      this.uniform<number>(name).value = value;
    };
    set('uCount', count);
    this.uniform<THREE.Vector3>('uCentre').value.copy(state.centre);
    set('uRadius', state.radius);
    set('uCore', state.core * s.core);
    set('uCoreRadius', (1 - s.depth) * 0.98 + state.flown * 0.6);
    set('uAge', state.age);
    set('uFlood', state.flood);
    set('uDry', state.dry);
    set('uFlash', state.flash * s.flash);
    set('uBand', s.band);
    set('uTwist', s.twist);
    set('uStreaks', s.streaks);
    set('uRings', s.rings);
    set('uWinding', s.winding);
    set('uCoverage', s.coverage);
    set('uOpacity', s.opacity);
    set('uGlow', s.glow);
    set('uLines', s.lines);
    set('uGrain', s.grain);
    set('uFray', s.fray);
    set('uFloodReach', s.floodReach);
    set('uFloodOpacity', s.floodOpacity);
    set('uLobes', s.lobes);
    set('uDissolve', s.dissolve);
    this.uniform<THREE.Color>('uPale').value.setHex(s.paleColour);
    this.uniform<THREE.Color>('uLine').value.setHex(s.lineColour);
  }

  override update(): void {
    const { camera } = this;
    camera.updateMatrixWorld();
    this.uniform<THREE.Matrix4>('uProjInv').value.copy(camera.projectionMatrixInverse);
    this.uniform<THREE.Matrix4>('uCamWorld').value.copy(camera.matrixWorld);
    this.uniform<THREE.Vector3>('uCamPos').value.setFromMatrixPosition(camera.matrixWorld);
    this.uniform<number>('uNear').value = camera.near;
    this.uniform<number>('uFar').value = camera.far;
    this.uniform<number>('uAspect').value = camera.aspect;
    this.uniform<number>('uPixel').value =
      (2 * Math.tan((camera.fov * Math.PI) / 360)) / this.height;
  }

  override setSize(_width: number, height: number): void {
    this.height = Math.max(1, height);
  }

  override dispose(): void {
    this.noise.dispose();
    super.dispose();
  }
}
