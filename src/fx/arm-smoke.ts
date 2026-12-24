import * as THREE from 'three';
import { ARM_SMOKE } from '../game/config';

/**
 * Arm smoke (M2.5): steam that streams off the arms in the arm colour. Particles launch from
 * random vertices on the arms, along the surface normal, then rise and are bent by one shared,
 * slowly changing flow field. Neighbouring particles follow the same currents, so they gather
 * into streams and curls instead of separate puffs. Each particle is a faint, soft disc that
 * grows as it ages; the look comes from many of them overlapping. Blending is additive, so the
 * steam reads as light in the dark room and the bloom catches it. `setAmount` scales the rate.
 */
export interface ArmSmokeOptions {
  /** Particles launched per second at amount 1. */
  ratePerAmount: number;
  maxParticles: number;
  lifeMin: number;
  lifeMax: number;
  size: number;
  endSize: number;
  speed: number;
  buoyancy: number;
  flow: number;
  flowScale: number;
  colour: THREE.ColorRepresentation;
  intensity: number;
  opacity: number;
}

const VERTEX = /* glsl */ `
uniform float uPixelScale;
attribute float aSize;
attribute float aAlpha;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelScale / max(-mv.z, 0.05);
  gl_Position = projectionMatrix * mv;
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uColour;
uniform float uIntensity;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r2 = dot(c, c) * 4.0;
  if (r2 > 1.0) discard;
  // Gaussian falloff with no hard rim, so overlapping particles merge into one body of steam.
  float a = exp(-r2 * 3.5) * vAlpha;
  if (a < 0.001) discard;
  // Additive blending multiplies by alpha itself, so the colour is not premultiplied here.
  gl_FragColor = vec4(uColour * uIntensity, a);
}
`;

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

interface Source {
  mesh: THREE.Mesh;
  position: Attribute;
  normal: Attribute | undefined;
  /** Distance along a long arm (`_arm_s`) and its nexus limit: only vertices below it are drawn. */
  armS: Attribute | undefined;
  limit: { value: number } | undefined;
}

/** Tries per launch to find a vertex that is drawn (past the nexus) before giving up. */
const LAUNCH_TRIES = 8;
/** Step along the normal used to skin the normal of a skinned mesh (mesh units). */
const NORMAL_PROBE = 0.01;

/** The shared flow field: a smooth, divergence-light swirl that drifts with time. */
export function flowAt(
  x: number,
  y: number,
  z: number,
  time: number,
  scale: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const sx = x * scale;
  const sy = y * scale;
  const sz = z * scale;
  return out.set(
    Math.sin(sy * 1.3 + time * 0.7) + Math.cos(sz * 0.9 - time * 0.4),
    0.5 * Math.sin(sx * 0.8 + sz * 0.6 + time * 0.5),
    Math.cos(sy * 1.1 - time * 0.6) + Math.sin(sx * 1.2 + time * 0.3),
  );
}

export class ArmSmoke {
  readonly points: THREE.Points;
  private readonly sources: Source[] = [];
  private readonly options: ArmSmokeOptions;
  private readonly random: () => number;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly positions: Float32Array;
  private readonly velocities: Float32Array;
  private readonly ages: Float32Array;
  private readonly lives: Float32Array;
  private readonly scales: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly world = new THREE.Vector3();
  private readonly outward = new THREE.Vector3();
  private readonly flow = new THREE.Vector3();
  private readonly normalMatrix = new THREE.Matrix3();
  private readonly probe = new THREE.Vector3();
  private amount: number = ARM_SMOKE.amount;
  private budget = 0;
  private cursor = 0;
  private time = 0;

  constructor(
    arms: readonly THREE.Object3D[],
    options: ArmSmokeOptions = ARM_SMOKE,
    random: () => number = Math.random,
    /** For long (rigged) arms: the nexus limit of the arm a mesh belongs to. */
    nexusOf: (arm: THREE.Object3D) => { value: number } | undefined = () => undefined,
  ) {
    this.options = options;
    this.random = random;
    for (const arm of arms) {
      const limit = nexusOf(arm);
      arm.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || obj.name.startsWith('eye_')) return;
        // Quantized GLBs load as interleaved attributes, so accept both kinds.
        const position = obj.geometry.getAttribute('position') as Attribute | undefined;
        if (position === undefined || position.count === 0) return;
        const normal = obj.geometry.getAttribute('normal') as Attribute | undefined;
        const armS = obj.geometry.getAttribute('_arm_s') as Attribute | undefined;
        this.sources.push({ mesh: obj, position, normal, armS, limit: armS ? limit : undefined });
      });
    }

    const n = options.maxParticles;
    this.positions = new Float32Array(n * 3);
    this.velocities = new Float32Array(n * 3);
    this.ages = new Float32Array(n);
    this.lives = new Float32Array(n);
    this.scales = new Float32Array(n);
    this.sizes = new Float32Array(n);
    this.alphas = new Float32Array(n);

    this.geometry = new THREE.BufferGeometry();
    const dynamic = (array: Float32Array, size: number): THREE.BufferAttribute =>
      new THREE.BufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', dynamic(this.positions, 3));
    this.geometry.setAttribute('aSize', dynamic(this.sizes, 1));
    this.geometry.setAttribute('aAlpha', dynamic(this.alphas, 1));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uColour: { value: new THREE.Color(options.colour) },
        uIntensity: { value: options.intensity },
        uPixelScale: { value: 1000 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = 'arm_smoke';
    this.points.frustumCulled = false;
  }

  /** Number of arm meshes the smoke launches from. Zero means no smoke can appear. */
  get sourceCount(): number {
    return this.sources.length;
  }

  /** Particles alive right now. */
  get aliveCount(): number {
    let alive = 0;
    for (const life of this.lives) if (life > 0) alive += 1;
    return alive;
  }

  /** How much steam is emitted, 0 to 1. */
  setAmount(amount: number): void {
    this.amount = Math.min(1, Math.max(0, amount));
  }

  /** Glow strength of the steam. Values above 1 feed the bloom; negative values clamp to 0. */
  setBrightness(brightness: number): void {
    const uniform = this.material.uniforms.uIntensity;
    if (uniform !== undefined) uniform.value = Math.max(0, brightness);
  }

  /** Keeps particle sizes in world units: call with the drawing-buffer height and camera fov. */
  setViewport(heightPx: number, fovDeg: number): void {
    const uniform = this.material.uniforms.uPixelScale;
    if (uniform === undefined) return;
    uniform.value = heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
  }

  /** Launches particles at the current rate and advances every live one by `dt` seconds. */
  update(dt: number): void {
    const step = Math.max(0, dt);
    this.time += step;
    this.budget += this.amount * this.options.ratePerAmount * step;
    while (this.budget >= 1) {
      this.budget -= 1;
      this.launch();
    }
    this.simulate(step);
    for (const name of ['position', 'aSize', 'aAlpha']) {
      const attribute = this.geometry.getAttribute(name);
      if (attribute !== undefined) attribute.needsUpdate = true;
    }
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }

  private launch(): void {
    const source = this.sources[Math.floor(this.random() * this.sources.length)];
    if (source === undefined) return;
    let vertex = Math.floor(this.random() * source.position.count);
    if (source.armS && source.limit) {
      // Long arms: only the length past the nexus is drawn, so only it smokes.
      let tries = 1;
      while (source.armS.getX(vertex) >= source.limit.value) {
        if (tries >= LAUNCH_TRIES) return;
        vertex = Math.floor(this.random() * source.position.count);
        tries += 1;
      }
    }
    const matrix = source.mesh.matrixWorld;
    if (source.mesh instanceof THREE.SkinnedMesh) {
      // Skinned: launch from the posed surface, and skin a point a little out along the normal to
      // find the posed normal.
      const mesh = source.mesh;
      this.world.fromBufferAttribute(source.position, vertex);
      if (source.normal !== undefined) {
        this.probe
          .fromBufferAttribute(source.normal, vertex)
          .multiplyScalar(NORMAL_PROBE)
          .add(this.world);
        mesh.applyBoneTransform(vertex, this.probe).applyMatrix4(matrix);
      }
      mesh.applyBoneTransform(vertex, this.world).applyMatrix4(matrix);
      if (source.normal !== undefined) this.outward.subVectors(this.probe, this.world).normalize();
      else this.outward.set(0, 1, 0);
    } else {
      this.world.fromBufferAttribute(source.position, vertex).applyMatrix4(matrix);
      if (source.normal !== undefined) {
        this.normalMatrix.getNormalMatrix(matrix);
        this.outward
          .fromBufferAttribute(source.normal, vertex)
          .applyMatrix3(this.normalMatrix)
          .normalize();
      } else {
        this.outward.set(0, 1, 0);
      }
    }

    const slot = this.cursor;
    this.cursor = (this.cursor + 1) % this.options.maxParticles;
    const speed = this.options.speed * (0.5 + this.random());
    const base = slot * 3;
    this.positions[base] = this.world.x;
    this.positions[base + 1] = this.world.y;
    this.positions[base + 2] = this.world.z;
    this.velocities[base] = this.outward.x * speed;
    this.velocities[base + 1] = this.outward.y * speed;
    this.velocities[base + 2] = this.outward.z * speed;
    const { lifeMin, lifeMax } = this.options;
    this.lives[slot] = lifeMin + (lifeMax - lifeMin) * this.random();
    this.ages[slot] = 0;
    this.scales[slot] = 0.7 + 0.6 * this.random();
  }

  private simulate(dt: number): void {
    const { maxParticles, buoyancy, flow, flowScale, size, endSize, opacity } = this.options;
    const drag = Math.max(0, 1 - 0.9 * dt);
    for (let i = 0; i < maxParticles; i += 1) {
      const life = this.lives[i] ?? 0;
      if (life <= 0) continue;
      const age = (this.ages[i] ?? 0) + dt;
      if (age >= life) {
        this.lives[i] = 0;
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        continue;
      }
      this.ages[i] = age;
      const t = age / life;
      const base = i * 3;
      const x = this.positions[base] ?? 0;
      const y = this.positions[base + 1] ?? 0;
      const z = this.positions[base + 2] ?? 0;
      // The flow grows as the steam leaves the arm, so it peels off smoothly, then curls.
      flowAt(x, y, z, this.time, flowScale, this.flow).multiplyScalar(flow * Math.min(1, t * 3));
      const vx = ((this.velocities[base] ?? 0) + this.flow.x * dt) * drag;
      const vy = ((this.velocities[base + 1] ?? 0) + (buoyancy + this.flow.y) * dt) * drag;
      const vz = ((this.velocities[base + 2] ?? 0) + this.flow.z * dt) * drag;
      this.velocities[base] = vx;
      this.velocities[base + 1] = vy;
      this.velocities[base + 2] = vz;
      this.positions[base] = x + vx * dt;
      this.positions[base + 1] = y + vy * dt;
      this.positions[base + 2] = z + vz * dt;
      this.sizes[i] = (size + (endSize - size) * Math.sqrt(t)) * (this.scales[i] ?? 1);
      // Fades in over the first fifth of its life, then thins out as it spreads.
      this.alphas[i] = opacity * Math.min(1, t * 5) * (1 - t) * (1 - t);
    }
  }
}
