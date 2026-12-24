import * as THREE from 'three';
import { slamNexusAt, type ActionDriver, type BodhiArmRig } from './bodhi-arm-rig';
import { gridCell } from './bodhi-laser';

/** The block's part of an arm's manifest (block_snake.py): the poses' grid and the clips. */
export interface BlockManifest {
  /** Bodhi's centre on the floor (x, z), in the figure's units. */
  centre: [number, number];
  game_scale: number;
  /** Where the player stands: degrees (0 ahead, + to Bodhi's left) and metres from his centre. */
  yaws: number[];
  dists: number[];
  centre_aim: [number, number];
  clips: { rise: string; aim: string; return: string };
}

/** Seconds. */
export const BLOCK_TIMING = {
  /** The poses toward the player blend in over the last part of the rise, so it arrives in one move. */
  riseOverlap: 0.25,
  /** The hand stays up this long, unless `hold` keeps it. */
  up: 1.2,
  /** Crossfade from the held pose to the return. */
  blend: 0.2,
  /** How quickly the hand follows the player round (per second). */
  follow: 8,
};

const smooth01 = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/**
 * Plays one arm's block: the arm loops up and over (rise), holds its hand between Bodhi's face and
 * the player (poses blended around `yaw` and `dist`), and goes back. It works like the laser's
 * driver, but stays up while `hold` is set.
 */
export class BlockDriver implements ActionDriver {
  readonly name = 'block';
  yaw = 0;
  dist = 18;
  private held = false;
  /** Which arm it is. */
  get arm(): number {
    return this.rig.arm;
  }

  readonly riseEnd: number;
  /** When the hand starts back, in seconds into the action. */
  private lowerAt: number;
  private readonly rise: THREE.AnimationAction;
  private readonly back: THREE.AnimationAction;
  private readonly aims: THREE.AnimationAction[];
  private readonly curves: { rise: number[]; aim: number[]; back: number[] };
  private readonly fps: { rise: number; aim: number; back: number };
  private readonly rest: number;

  private readonly feet = new THREE.Vector3();

  constructor(
    private readonly rig: BodhiArmRig,
    readonly spec: BlockManifest,
  ) {
    const m = rig.manifest;
    const once = (clip: THREE.AnimationClip): THREE.AnimationAction => {
      const action = rig.mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      return action;
    };
    const clip = (name: string): THREE.AnimationClip => {
      const found = rig.clip(name);
      if (!found) throw new Error(`arm ${rig.arm}: block clip ${name} missing`);
      return found;
    };
    const curve = (name: string): number[] => {
      const v = m[`${name}_nexus_limit`];
      return Array.isArray(v) ? (v as number[]) : [];
    };
    const { rise, aim, return: back } = spec.clips;
    this.rise = once(clip(rise));
    this.back = once(clip(back));
    // Four copies of the poses, each held at one: the four around the player.
    this.aims = [0, 1, 2, 3].map((i) => {
      const copy = clip(aim).clone();
      copy.name = `${aim}#${i}`;
      return once(copy);
    });
    this.curves = { rise: curve(rise), aim: curve(aim), back: curve(back) };
    const fps = (name: string): number => m.clips[name]?.fps ?? m.fps;
    this.fps = { rise: fps(rise), aim: fps(aim), back: fps(back) };
    this.rest = m.nexus_limit;
    this.riseEnd = this.rise.getClip().duration;
    this.lowerAt = this.riseEnd + BLOCK_TIMING.up;
  }

  /** Never ends while held. */
  get returnsAt(): number {
    return this.hold ? Infinity : this.lowerAt;
  }

  get duration(): number {
    if (this.hold) return Infinity;
    return this.lowerAt + BLOCK_TIMING.blend + this.back.getClip().duration;
  }

  /** The hand is in front of the face at `t` seconds in. */
  coversAt(t: number): boolean {
    return t >= this.riseEnd * 0.85 && (this.hold || t < this.lowerAt + BLOCK_TIMING.blend);
  }

  /** Keeps the hand up; letting go sends it back from now, and once it goes it cannot be stopped. */
  get hold(): boolean {
    return this.held;
  }

  set hold(on: boolean) {
    const now = this.rig.actionProgress;
    if (on && now > this.lowerAt) return;
    if (this.held && !on) this.lowerAt = Math.max(this.riseEnd, now);
    this.held = on;
  }

  /** Turns the block toward the player (their feet, in world space) over `dt`. */
  aimAt(player: THREE.Vector3, dt: number): void {
    const [cx, cz] = this.spec.centre;
    this.rig.root.updateWorldMatrix(true, false);
    const feet = this.rig.root.worldToLocal(this.feet.copy(player));
    const dx = feet.x - cx;
    const dz = feet.z - cz;
    const k = 1 - Math.exp(-BLOCK_TIMING.follow * dt);
    this.yaw += (THREE.MathUtils.radToDeg(Math.atan2(dx, dz)) - this.yaw) * k;
    this.dist += (Math.hypot(dx, dz) * this.spec.game_scale - this.dist) * k;
  }

  start(): void {
    this.lowerAt = this.riseEnd + BLOCK_TIMING.up;
    for (const action of [this.rise, this.back, ...this.aims]) {
      action.reset();
      action.paused = true;
      action.setEffectiveWeight(0);
      action.play();
    }
  }

  stop(): void {
    this.held = false;
    for (const action of [this.rise, this.back, ...this.aims]) action.stop();
  }

  apply(t: number, weight: number): number {
    const T = BLOCK_TIMING;
    const lowering = this.hold ? 0 : smooth01((t - this.lowerAt) / T.blend);
    const arrived = smooth01((t - (this.riseEnd - T.riseOverlap)) / T.riseOverlap);
    const share = { rise: 1 - arrived, aim: arrived * (1 - lowering), back: arrived * lowering };
    this.rise.time = Math.min(t, this.riseEnd);
    this.back.time = Math.max(0, Math.min(t - this.lowerAt, this.back.getClip().duration));
    this.rise.setEffectiveWeight(weight * share.rise);
    this.back.setEffectiveWeight(weight * share.back);
    const { yaws, dists } = this.spec;
    const [i, u] = gridCell(yaws, this.yaw);
    const [j, v] = gridCell(dists, this.dist);
    const n = yaws.length;
    const around: Array<[number, number]> = [
      [j * n + i, (1 - u) * (1 - v)],
      [j * n + i + 1, u * (1 - v)],
      [(j + 1) * n + i, (1 - u) * v],
      [(j + 1) * n + i + 1, u * v],
    ];
    let aimed = 0;
    around.forEach(([pose, w], slot) => {
      const action = this.aims[slot];
      if (!action) return;
      // Pose p is Blender frame p + 1, which the exporter times at (p + 1) / fps.
      action.time = (pose + 1) / this.fps.aim;
      action.setEffectiveWeight(weight * share.aim * w);
      aimed += w * (this.curves.aim[pose] ?? this.rest);
    });
    const { curves, fps, rest } = this;
    return (
      share.rise * slamNexusAt(curves.rise, fps.rise, this.rise.time, rest) +
      share.aim * aimed +
      share.back * slamNexusAt(curves.back, fps.back, this.back.time, rest)
    );
  }
}

/** The arm's block, registered as its `block` action; null if its rig has no block clips. */
export function addBlock(rig: BodhiArmRig): BlockDriver | null {
  const spec = rig.manifest['block'] as BlockManifest | undefined;
  if (!spec) return null;
  const driver = new BlockDriver(rig, spec);
  rig.addDriver(driver);
  return driver;
}
