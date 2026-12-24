/**
 * Bodhi's grab and throw (arms 1 and 3, M3.2): the arm bends at an elbow and reaches behind the back to
 * the nexus, takes a ball of itself, pulls it into a windup and throws it overhand at the player.
 *
 * The clips (throw_y-40, throw_y0, throw_y40) are the same throw aimed at three yaws; the driver blends
 * the two around the player's direction. The aim follows the player through the reach and the windup
 * and holds from `THROW_TUNING.aimHold` before the release, so the arm does not swing mid-throw.
 *
 * The ball forms in the hand at the grab (manifest `throw.grab_time`), rides on the palm and leaves it at
 * the release (`throw.release_time`). Its flight is solved to land on the player: between a fastball and a
 * lob (flight time grows with distance), with its highest point kept under the bells (`apexMax`).
 * On the floor, or on the player, it splats into sludge (`SludgeField`), which slows the player.
 *
 * Units: world space; `metresPerUnit` converts the game tunables (1 in the game, the figure's game scale
 * in the dev viewer).
 */
import * as THREE from 'three';
import type { ActionDriver, BodhiArmRig } from './bodhi-arm-rig';
import { slamNexusAt } from './bodhi-arm-rig';

export interface ThrowManifest {
  yaws: number[];
  clips: Record<string, string>;
  /** Seconds into the clips. */
  grab_time: number;
  release_time: number;
  ball: { node: string; radius: number; offset: [number, number, number] };
}

/** Game tunables, in metres and seconds. */
export const THROW_TUNING = {
  /** The aim follows the player until this long before the release, then holds. */
  aimHold: 0.25,
  /** How fast the arm's aim may turn (degrees a second). */
  aimTurn: 150,
  /** The ball forms over this long, from just before the grab. */
  form: 0.25,
  /** Flight time (s) = base + distance (m) x perDistance, clamped: between a fastball and a lob. */
  flightBase: 0.45,
  flightPerMetre: 0.032,
  flightMin: 0.6,
  flightMax: 1.6,
  /** The ball's highest point stays below this (m above the floor): the bells hang from 9 m. */
  apexMax: 8.3,
  /** Aimed at the player's middle (m above the floor). */
  aimHeight: 1.0,
  gravity: 9.8,
  /** The player's capsule for a direct hit (m). */
  playerRadius: 0.4,
  playerHeight: 1.9,
};

export type ThrowPhase = 'idle' | 'reach' | 'hold' | 'throw' | 'recover';

/** Linear weights over a sorted 1D grid of yaws: [index, weight] pairs (one or two). */
export function yawWeights(yaws: readonly number[], yaw: number): Array<[number, number]> {
  const n = yaws.length;
  if (n === 0) return [];
  if (n === 1 || yaw <= (yaws[0] ?? 0)) return [[0, 1]];
  if (yaw >= (yaws[n - 1] ?? 0)) return [[n - 1, 1]];
  let i = 0;
  while (i < n - 2 && yaw > (yaws[i + 1] ?? 0)) i++;
  const a = yaws[i] ?? 0;
  const b = yaws[i + 1] ?? 1;
  const u = (yaw - a) / (b - a);
  return [
    [i, 1 - u],
    [i + 1, u],
  ];
}

/**
 * Launch velocity from `from` to `to` under gravity `g` (world units, downward), with the flight time
 * `flight` (s), lowered (a flatter, faster throw) if the arc would rise above `apexY`.
 */
export function solveThrow(
  from: THREE.Vector3,
  to: THREE.Vector3,
  g: number,
  flight: number,
  apexY: number,
  out = new THREE.Vector3(),
): { velocity: THREE.Vector3; flight: number } {
  let T = flight;
  const vyFor = (t: number): number => (to.y - from.y + 0.5 * g * t * t) / t;
  let vy = vyFor(T);
  if (vy > 0 && from.y + (vy * vy) / (2 * g) > apexY && apexY > from.y) {
    // Too high: the vertical speed that just reaches apexY, and the flight time that gives.
    vy = Math.sqrt(2 * g * (apexY - from.y));
    T = (vy + Math.sqrt(vy * vy + 2 * g * (from.y - to.y))) / g;
  }
  out.set((to.x - from.x) / T, vy, (to.z - from.z) / T);
  return { velocity: out, flight: T };
}

/** Plays the three yaw clips blended toward `yaw` (set by the controller). */
export class ThrowDriver implements ActionDriver {
  readonly name = 'throw';
  readonly duration: number;
  yaw = 0;
  private readonly actions: THREE.AnimationAction[];
  private readonly curves: number[][];
  private readonly fps: number[];
  private readonly rest: number;

  constructor(
    rig: BodhiArmRig,
    private readonly spec: ThrowManifest,
  ) {
    const m = rig.manifest;
    this.actions = spec.yaws.map((y) => {
      const name = spec.clips[String(y)] ?? '';
      const clip = rig.clip(name);
      if (!clip) throw new Error(`arm ${rig.arm}: throw clip ${name} missing`);
      const a = rig.mixer.clipAction(clip);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      return a;
    });
    this.curves = spec.yaws.map((y) => {
      const v = m[`${spec.clips[String(y)] ?? ''}_nexus_limit`];
      return Array.isArray(v) ? (v as number[]) : [];
    });
    this.fps = spec.yaws.map((y) => m.clips[spec.clips[String(y)] ?? '']?.fps ?? m.fps);
    this.rest = m.nexus_limit;
    this.duration = Math.max(...this.actions.map((a) => a.getClip().duration));
  }

  get returnsAt(): number {
    return this.spec.release_time + 0.35;
  }

  start(): void {
    for (const a of this.actions) {
      a.reset();
      a.paused = true;
      a.setEffectiveWeight(0);
      a.play();
    }
  }

  stop(): void {
    for (const a of this.actions) a.stop();
  }

  apply(t: number, weight: number): number {
    const ws = yawWeights(this.spec.yaws, this.yaw);
    let nexus = 0;
    let total = 0;
    this.actions.forEach((a, i) => {
      a.time = Math.min(t, a.getClip().duration);
      const w = ws.find(([j]) => j === i)?.[1] ?? 0;
      a.setEffectiveWeight(weight * w);
      if (w > 0) {
        nexus += w * slamNexusAt(this.curves[i] ?? [], this.fps[i] ?? 24, a.time, this.rest);
        total += w;
      }
    });
    return total > 0 ? nexus / total : this.rest;
  }
}

/** A ball in flight (or held), for the effects and the hit test. */
export interface ThrowBall {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  /** 0..1 while it forms in the hand, then 1. */
  scale: number;
  state: 'none' | 'held' | 'flying';
  /** Spin, radians a second, about `spinAxis`. */
  spin: number;
  readonly spinAxis: THREE.Vector3;
}

/** One arm's throw: phases, aim, the ball, its flight, and where it lands. */
export class BodhiThrow {
  readonly driver: ThrowDriver;
  readonly ball: ThrowBall = {
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    scale: 0,
    state: 'none',
    spin: 0,
    spinAxis: new THREE.Vector3(1, 0, 0),
  };
  phase: ThrowPhase = 'idle';
  /** Set on the frame the ball lands: where (world) and whether it hit the player. */
  landed: { at: THREE.Vector3; onPlayer: boolean } | null = null;
  private readonly palm: THREE.Object3D;
  private readonly offset: THREE.Vector3;
  private readonly tmp = new THREE.Vector3();
  private readonly inv = new THREE.Matrix4();
  private released = false;
  private prevT = -1;

  /**
   * @param centre Bodhi's centre on the floor, in the figure's own frame (x, z): yaws are measured from it
   * @param floorY world height of the floor
   * @param metresPerUnit metres per world unit
   */
  constructor(
    private readonly rig: BodhiArmRig,
    readonly spec: ThrowManifest,
    private readonly centre: [number, number],
    private readonly floorY: number,
    private readonly metresPerUnit = 1,
  ) {
    this.driver = new ThrowDriver(rig, spec);
    rig.addDriver(this.driver);
    const palm = rig.root.getObjectByName(spec.ball.node);
    if (!palm) throw new Error(`arm ${rig.arm}: no ${spec.ball.node} bone`);
    this.palm = palm;
    this.offset = new THREE.Vector3(...spec.ball.offset);
  }

  static fromRig(
    rig: BodhiArmRig,
    centre: [number, number],
    floorY: number,
    metresPerUnit = 1,
  ): BodhiThrow | null {
    const spec = rig.manifest['throw'] as ThrowManifest | undefined;
    return spec ? new BodhiThrow(rig, spec, centre, floorY, metresPerUnit) : null;
  }

  get arm(): number {
    return this.rig.arm;
  }

  private get u(): number {
    return 1 / this.metresPerUnit;
  }

  /** The ball's radius in world units. */
  get ballRadius(): number {
    // The manifest radius is in the arm's own units; the figure may be scaled (to metres in game).
    return this.spec.ball.radius * this.rig.root.getWorldScale(this.scaleProbe).x;
  }
  private readonly scaleProbe = new THREE.Vector3();

  /** Yaw (degrees) of a world point from Bodhi's centre, in the figure's frame. */
  yawOf(world: THREE.Vector3): number {
    this.rig.root.updateWorldMatrix(true, false);
    this.inv.copy(this.rig.root.matrixWorld).invert();
    const p = this.tmp.copy(world).applyMatrix4(this.inv);
    return THREE.MathUtils.radToDeg(Math.atan2(p.x - this.centre[0], p.z - this.centre[1]));
  }

  /** Before the arms update: phase and aim. `player` is the player's feet (world). */
  update(dt: number, player: THREE.Vector3): void {
    const S = this.spec;
    const K = THROW_TUNING;
    const t = this.rig.actionName === 'throw' ? this.rig.actionProgress : -1;
    if (t < 0) {
      this.phase = 'idle';
      this.released = false;
      this.prevT = -1;
      return;
    }
    if (this.prevT < 0) {
      // Starting: aim straight at the player.
      this.driver.yaw = this.yawOf(player);
      this.released = false;
    }
    this.phase =
      t < S.grab_time
        ? 'reach'
        : t < S.release_time - 0.3
          ? 'hold'
          : t < S.release_time + 0.35
            ? 'throw'
            : 'recover';
    if (t < S.release_time - K.aimHold) {
      const want = this.yawOf(player);
      const step = K.aimTurn * dt;
      this.driver.yaw += THREE.MathUtils.clamp(want - this.driver.yaw, -step, step);
    }
    this.prevT = t;
  }

  /** After the arms are posed: the ball in the hand, the launch, the flight and the landing. */
  afterPose(dt: number, player: THREE.Vector3): void {
    const S = this.spec;
    const K = THROW_TUNING;
    const b = this.ball;
    this.landed = null;
    const t = this.rig.actionName === 'throw' ? this.rig.actionProgress : -1;
    if (b.state !== 'flying') {
      if (t >= S.grab_time - K.form && !this.released) {
        this.palm.updateWorldMatrix(true, false);
        b.position.copy(this.offset).applyMatrix4(this.palm.matrixWorld);
        b.scale = THREE.MathUtils.smoothstep(t, S.grab_time - K.form, S.grab_time + 0.05);
        b.state = 'held';
        if (t >= S.release_time) this.launch(player);
      } else if (b.state === 'held') {
        b.state = 'none';
      }
    }
    if (b.state === 'flying') this.fly(dt, player);
  }

  private launch(player: THREE.Vector3): void {
    const K = THROW_TUNING;
    const b = this.ball;
    const u = this.u;
    this.released = true;
    const target = this.tmp.copy(player).setY(this.floorY + K.aimHeight * u);
    const dist = Math.hypot(target.x - b.position.x, target.z - b.position.z) * this.metresPerUnit;
    const flight = THREE.MathUtils.clamp(
      K.flightBase + dist * K.flightPerMetre,
      K.flightMin,
      K.flightMax,
    );
    solveThrow(b.position, target, K.gravity * u, flight, this.floorY + K.apexMax * u, b.velocity);
    b.state = 'flying';
    b.scale = 1;
    b.spin = 9 + Math.random() * 5;
    b.spinAxis.set(-b.velocity.z, 0, b.velocity.x).normalize();
  }

  private fly(dt: number, player: THREE.Vector3): void {
    const K = THROW_TUNING;
    const b = this.ball;
    const u = this.u;
    const r = this.ballRadius;
    const steps = Math.max(1, Math.ceil((b.velocity.length() * dt) / r));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      b.velocity.y -= K.gravity * u * h;
      b.position.addScaledVector(b.velocity, h);
      // The player: a capsule from the feet up.
      const py = THREE.MathUtils.clamp(b.position.y, player.y, player.y + K.playerHeight * u);
      const dx = b.position.x - player.x;
      const dz = b.position.z - player.z;
      const dy = b.position.y - py;
      if (Math.hypot(dx, dy, dz) < K.playerRadius * u + r) {
        this.land(this.tmp.set(player.x, this.floorY, player.z), true);
        return;
      }
      if (b.position.y - r <= this.floorY) {
        this.land(this.tmp.set(b.position.x, this.floorY, b.position.z), false);
        return;
      }
    }
  }

  private land(at: THREE.Vector3, onPlayer: boolean): void {
    this.ball.state = 'none';
    this.ball.scale = 0;
    this.landed = { at: at.clone(), onPlayer };
  }
}
