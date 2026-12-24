import * as THREE from 'three';
import type { BellRing } from '../audio/bell-sound';
import { loadGltf } from '../core/assets';
import { BELLS, ROOM } from './config';

/**
 * The dragon bells (arena layout): large bells on short chains from the top of the walls. An arrow
 * that hits one sets it swinging, like a damped pendulum, and makes it ring (`ring` counts down,
 * and a sound plays later through the `onRing` hook).
 */

/**
 * Where a segment from `a` to `b` first meets a solid cylinder standing on the y axis
 * (radius, from yMin to yMax), as a share 0 to 1 of the way along, or null. A segment that starts
 * inside gives 0. Pure maths, in the cylinder's own space.
 */
export function segmentCylinderHit(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  yMin: number,
  yMax: number,
): number | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  // When the segment is inside the circle: a span of t.
  const qa = dx * dx + dz * dz;
  const qb = 2 * (a.x * dx + a.z * dz);
  const qc = a.x * a.x + a.z * a.z - radius * radius;
  let lo = 0;
  let hi = 1;
  if (qa < 1e-12) {
    if (qc > 0) return null;
  } else {
    const disc = qb * qb - 4 * qa * qc;
    if (disc < 0) return null;
    const root = Math.sqrt(disc);
    lo = Math.max(lo, (-qb - root) / (2 * qa));
    hi = Math.min(hi, (-qb + root) / (2 * qa));
  }
  // And when it is between the cylinder's ends.
  if (Math.abs(dy) < 1e-12) {
    if (a.y < yMin || a.y > yMax) return null;
  } else {
    const t1 = (yMin - a.y) / dy;
    const t2 = (yMax - a.y) / dy;
    lo = Math.max(lo, Math.min(t1, t2));
    hi = Math.min(hi, Math.max(t1, t2));
  }
  return lo <= hi ? lo : null;
}

export interface SwingOptions {
  /** Pivot to the bell's centre of mass, in metres: sets how fast it swings. */
  readonly length: number;
  /** 1/s: the amplitude falls by e^(-damping/2) each second. */
  readonly damping: number;
  readonly maxAngle: number;
  readonly gravity?: number;
}

/**
 * A pendulum that swings in both horizontal directions. `x` tilts about the world x axis (the
 * bell moves toward -z for positive x), `z` about the z axis (toward +x for positive z). Small
 * angles, so the two directions do not affect each other.
 */
export class Swing {
  x = 0;
  z = 0;
  vx = 0;
  vz = 0;
  /** Angular speed an arrow has given but the bell has not taken up yet (it is heavy: it eases in). */
  private pushX = 0;
  private pushZ = 0;
  private readonly stiffness: number;

  constructor(private readonly options: SwingOptions) {
    this.stiffness = (options.gravity ?? 9.81) / options.length;
  }

  /**
   * Gives the bell angular speed (rad/s) about the world x and z axes. A heavy bell does not
   * jump to speed: the push is taken up over a fraction of a second (`BELLS.swing.pushSeconds`).
   */
  kick(vx: number, vz: number): void {
    this.pushX += vx;
    this.pushZ += vz;
  }

  /** Whether the bell is moving enough to bother updating. */
  get moving(): boolean {
    return (
      Math.abs(this.x) +
        Math.abs(this.z) +
        Math.abs(this.vx) +
        Math.abs(this.vz) +
        Math.abs(this.pushX) +
        Math.abs(this.pushZ) >
      1e-4
    );
  }

  /** Stops it dead, hanging straight. */
  rest(): void {
    this.x = this.z = this.vx = this.vz = this.pushX = this.pushZ = 0;
  }

  /** How far it is swinging now: the tilt it would reach with no damping (radians). */
  get amplitude(): number {
    const vx = this.vx + this.pushX;
    const vz = this.vz + this.pushZ;
    return Math.sqrt(this.x ** 2 + this.z ** 2 + (vx ** 2 + vz ** 2) / this.stiffness);
  }

  step(dt: number): void {
    const { damping, maxAngle } = this.options;
    // Small sub-steps keep it stable if a frame runs long.
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    const take = 1 - Math.exp(-h / BELLS.swing.pushSeconds);
    for (let i = 0; i < steps; i++) {
      const gx = this.pushX * take;
      const gz = this.pushZ * take;
      this.pushX -= gx;
      this.pushZ -= gz;
      this.vx += gx;
      this.vz += gz;
      this.vx += (-this.stiffness * this.x - damping * this.vx) * h;
      this.vz += (-this.stiffness * this.z - damping * this.vz) * h;
      this.x += this.vx * h;
      this.z += this.vz * h;
    }
    // Never past the largest tilt: stop there instead of swinging through the walls.
    const tilt = Math.hypot(this.x, this.z);
    if (tilt > maxAngle) {
      const k = maxAngle / tilt;
      this.x *= k;
      this.z *= k;
      this.vx *= 0.5;
      this.vz *= 0.5;
    }
    if (!this.moving) this.rest();
  }
}

/** The bell's hit shape in the pivot's own space: a cylinder under the pivot. */
export interface BellShape {
  readonly radius: number;
  readonly yMin: number;
  readonly yMax: number;
}

/**
 * Sizes `model` to `height` and hangs it under `pivot` at the origin: centred, top `chain` metres
 * below the pivot. Returns the hit cylinder in the pivot's space. The pivot must be at the origin,
 * unturned, and unscaled while this runs.
 */
export function hangModel(
  model: THREE.Object3D,
  pivot: THREE.Object3D,
  options: { height: number; chain: number; hitRadius: number },
): BellShape {
  pivot.position.set(0, 0, 0);
  pivot.rotation.set(0, 0, 0);
  pivot.updateMatrixWorld(true);
  model.position.set(0, 0, 0);
  model.rotation.set(0, 0, 0);
  model.scale.setScalar(1);
  model.updateMatrixWorld(true);
  const raw = new THREE.Box3().setFromObject(model);
  model.scale.setScalar(options.height / Math.max(1e-3, raw.max.y - raw.min.y));
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  model.position.set(
    -(box.min.x + box.max.x) / 2,
    -options.chain - box.max.y,
    -(box.min.z + box.max.z) / 2,
  );
  model.updateMatrixWorld(true);
  const width = Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
  return {
    radius: (width / 2) * options.hitRadius,
    yMin: -options.chain - options.height,
    yMax: -options.chain,
  };
}

export class Bell {
  /** The pivot at the top of the chain: it is what swings. */
  readonly root = new THREE.Group();
  readonly swing: Swing;
  /** 1 right after a hit, falling to 0 over `ringSeconds` (for the sound, later). */
  ring = 0;
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly lever = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly torque = new THREE.Vector3();

  constructor(
    model: THREE.Object3D,
    readonly shape: BellShape,
    readonly index: number,
    /** The pivot's place at rest, and its yaw. */
    readonly rest: THREE.Vector3,
    yaw: number,
    chain: THREE.Object3D | null,
  ) {
    this.root.name = `dragon_bell_${index}`;
    this.root.add(model);
    if (chain) this.root.add(chain);
    // Yaw first (innermost), then the tilt about the world x and z axes.
    this.root.rotation.order = 'ZXY';
    this.root.position.copy(rest);
    this.root.rotation.y = yaw;
    // The pendulum swings about the pivot; its weight is the bell, whose middle is this far down.
    const length = Math.max(1, (-shape.yMin - shape.yMax) / 2);
    this.swing = new Swing({
      length,
      damping: BELLS.swing.damping,
      maxAngle: BELLS.swing.maxAngle,
    });
  }

  /**
   * Tests the arrow's path this step (world space, `from` to `to`). On a hit the bell is pushed
   * along the arrow's direction, and the hit is returned (`settled`: it hung still enough to stun).
   */
  hit(from: THREE.Vector3, to: THREE.Vector3): { strength: number; settled: boolean } | null {
    this.root.updateMatrixWorld(true);
    this.from.copy(from);
    this.to.copy(to);
    this.root.worldToLocal(this.from);
    this.root.worldToLocal(this.to);
    const { radius, yMin, yMax } = this.shape;
    const t = segmentCylinderHit(this.from, this.to, radius, yMin, yMax);
    if (t === null) return null;
    this.point.lerpVectors(from, to, t);
    this.direction.subVectors(to, from);
    if (this.direction.lengthSq() < 1e-12) return null;
    this.direction.normalize();
    // The push turns about the pivot: lever (pivot to hit point) crossed with the arrow's direction.
    this.root.getWorldPosition(this.lever);
    this.lever.subVectors(this.point, this.lever);
    this.torque.crossVectors(this.lever, this.direction);
    const { settled } = this;
    this.swing.kick(this.torque.x * BELLS.swing.hitGain, this.torque.z * BELLS.swing.hitGain);
    this.ring = 1;
    return { strength: Math.min(1, this.torque.length() / -this.shape.yMin), settled };
  }

  /** Whether the swing has died down (BELLS.settledAngle), so ringing it stuns again. */
  get settled(): boolean {
    return this.swing.amplitude < BELLS.settledAngle;
  }

  /** A push without an arrow (the debug panel): about as hard as a good hit, toward `direction`. */
  nudge(direction: THREE.Vector3): void {
    this.lever.set(0, (this.shape.yMin + this.shape.yMax) / 2, 0);
    this.torque.crossVectors(this.lever, this.direction.copy(direction).normalize());
    this.swing.kick(this.torque.x * BELLS.swing.hitGain, this.torque.z * BELLS.swing.hitGain);
    this.ring = 1;
  }

  update(dt: number): void {
    this.ring = Math.max(0, this.ring - dt / BELLS.ringSeconds);
    this.swing.step(dt);
    // Only the swing moves the bell. (A small fast wobble on top read as jitter at 20 to 30 fps.)
    this.root.rotation.x = this.swing.x;
    this.root.rotation.z = this.swing.z;
  }
}

/** The bells in the room. */
export interface BellSet {
  readonly bells: readonly Bell[];
  /** Tests an arrow's path this step against every bell; true when one was hit (the arrow stops). */
  hit(from: THREE.Vector3, to: THREE.Vector3): boolean;
  /** Debug: rings a bell as a good hit from the entrance side would. */
  strike(index: number): void;
  /** Hangs every bell still, ready to stun (a new game). */
  rest(): void;
  update(dt: number): void;
  /** Called whenever a bell is rung. */
  onRing(listener: (ring: BellRing) => void): void;
}

export function createBellSet(bells: readonly Bell[]): BellSet {
  const listeners: Array<(ring: BellRing) => void> = [];
  const worldPosition = new THREE.Vector3();
  const notify = (bell: Bell, strength: number, settled: boolean): void => {
    bell.root.getWorldPosition(worldPosition);
    for (const listener of listeners) {
      listener({ index: bell.index, settled, strength, position: worldPosition.clone() });
    }
  };
  return {
    bells,
    strike(index) {
      const bell = bells[index];
      if (!bell) return;
      const { settled } = bell;
      bell.nudge(new THREE.Vector3(0, 0, -1));
      notify(bell, 1, settled);
    },
    hit(from, to) {
      for (const bell of bells) {
        const result = bell.hit(from, to);
        if (!result) continue;
        notify(bell, result.strength, result.settled);
        return true;
      }
      return false;
    },
    rest() {
      for (const bell of bells) {
        bell.swing.rest();
        bell.ring = 0;
      }
    },
    update(dt) {
      for (const bell of bells) bell.update(dt);
    },
    onRing(listener) {
      listeners.push(listener);
    },
  };
}

/** Loads the bells. Resolves null (and the room stays as it is) if the model is missing. */
export async function loadBells(scene: THREE.Scene): Promise<BellSet | null> {
  try {
    const gltf = await loadGltf(BELLS.url);
    // The model's glow image is all but black (at most 15 of 255): it is not worth a 2048 px texture.
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const material: unknown = obj.material;
      if (!(material instanceof THREE.MeshStandardMaterial)) return;
      material.emissiveMap = null;
      material.emissive.set(0x000000);
    });
    const top = ROOM.floorY + ROOM.wallHeight;
    const chainLength = top - (ROOM.floorY + BELLS.bottom + BELLS.height);
    const chainMaterial = new THREE.MeshStandardMaterial({
      color: 0x2a2a2e,
      metalness: 0.8,
      roughness: 0.5,
    });
    const chainGeometry = new THREE.CylinderGeometry(
      BELLS.chainRadius,
      BELLS.chainRadius,
      chainLength,
      8,
      1,
    );
    const bells = BELLS.positions.map((place, index) => {
      // Each bell has its own copy of the scene graph; the geometry and materials are shared.
      const model = gltf.scene.clone(true);
      const pivot = new THREE.Group();
      const shape = hangModel(model, pivot, {
        height: BELLS.height,
        chain: chainLength,
        hitRadius: BELLS.hitRadius,
      });
      const chain = new THREE.Mesh(chainGeometry, chainMaterial);
      chain.position.y = -chainLength / 2;
      const bell = new Bell(
        model,
        shape,
        index,
        new THREE.Vector3(place.x, top, place.z),
        BELLS.yaw[index] ?? 0,
        chain,
      );
      scene.add(bell.root);
      return bell;
    });
    return createBellSet(bells);
  } catch (error) {
    console.warn(`bells not found at ${BELLS.url}; the room stays without them`, error);
    return null;
  }
}
