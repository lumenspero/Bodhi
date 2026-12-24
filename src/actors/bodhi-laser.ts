/**
 * Bodhi's laser (arm 2, M3.2): the top arm arches over the head, points at the player and fires a beam.
 *
 * Timeline (seconds, `LASER_TIMING`):
 *   rise     the arm arches up and over the head into the point (clip laser_rise)
 *   charge   3 s: the finger tracks the player closely while a pulsing glow with sparks builds on the tip
 *   recoil   1 s: the hand draws back a little and the aim holds where the player was (the tell)
 *   fire     3 s: a steady beam from the fingertip; its aim chases the player at a capped speed, slower
 *            than a run, so a player who keeps running stays ahead of it, but turning back (or a wall,
 *            or a corner) can put them in it
 *   return   the arm comes back over the top to rest (clip laser_return)
 *
 * Aiming: laser_aim holds one arm pose per (yaw, distance) on a grid over the arena (`manifest.laser`).
 * The driver blends the four poses around the aim point (bilinear), so the finger follows it. The beam
 * leaves the fingertip along the finger's own line (index knuckle to tip), so it always matches the finger.
 *
 * Units: the controller works in world space. `metresPerUnit` converts the game tunables (metres, m/s):
 * 1 in the game (the figure is scaled to metres), the figure's game scale in the dev viewer.
 */
import * as THREE from 'three';
import type { ActionDriver, BodhiArmRig } from './bodhi-arm-rig';
import { slamNexusAt } from './bodhi-arm-rig';

export interface LaserManifest {
  tip_node: string;
  tip_length: number;
  /** The index finger's first bone: the beam leaves along the finger, knuckle to tip. */
  knuckle_node?: string;
  /** Metres per figure unit in the game. */
  game_scale: number;
  /** Bodhi's centre in figure space (x, z). */
  centre: [number, number];
  /** Height of the aim points above the floor, metres. */
  aim_height: number;
  yaws: number[];
  dists: number[];
  centre_aim: [number, number];
  clips: { rise: string; aim: string; return: string };
}

/** Seconds. */
export const LASER_TIMING = {
  charge: 3,
  recoil: 1,
  fire: 3,
  /**
   * The aim poses (toward the player) blend in over the last part of the rise, while the arm is still
   * arcing, so it arrives on target in one move. Seconds before the rise ends.
   */
  riseOverlap: 0.55,
  /** Crossfade: aim poses -> return start. */
  blend: 0.3,
};

/** Game tunables, in metres and seconds. */
export const LASER_TUNING = {
  /** While charging, the aim follows the player with this spring rate (1/s): a slight, visible lag. */
  chargeFollow: 6,
  /** While firing, the aim chases the player at most this fast (m/s). A run is about 4 m/s. */
  fireSpeed: 3.1,
  /** ...and turns toward them with this spring rate (1/s), so it sweeps rather than snaps. */
  fireFollow: 4,
  /** Recoil: the aim distance stretches by this factor at full recoil (the finger tilts up and back). */
  recoilReach: 1.7,
  /** The beam: core radius for hits (m) and the player's capsule radius (m) and height (m). */
  beamRadius: 0.35,
  playerRadius: 0.35,
  playerHeight: 1.9,
  /** Beam length when it misses the floor (m). */
  maxLength: 80,
  /** The beam grows from the fingertip over this long when it fires (s). */
  grow: 0.12,
};

export type LaserPhase = 'idle' | 'rise' | 'charge' | 'recoil' | 'fire' | 'return';

const smooth01 = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** Bilinear weights on a sorted 1D grid: lower index and fraction, clamped at the ends. */
export function gridCell(grid: readonly number[], v: number): [number, number] {
  const n = grid.length;
  if (n < 2) return [0, 0];
  if (v <= (grid[0] ?? 0)) return [0, 0];
  if (v >= (grid[n - 1] ?? 0)) return [n - 2, 1];
  let i = 0;
  while (i < n - 2 && v > (grid[i + 1] ?? 0)) i++;
  const a = grid[i] ?? 0;
  const b = grid[i + 1] ?? 1;
  return [i, (v - a) / (b - a)];
}

/**
 * Plays the laser's clips on arm 2: the rise, the aim poses blended around `yaw`/`dist` (set by the
 * controller each frame), the return. Phase times come from `LASER_TIMING`.
 */
export class LaserDriver implements ActionDriver {
  readonly name = 'laser';
  readonly duration: number;
  /** Where to aim: degrees (0 ahead, + to Bodhi's left), metres from Bodhi's centre along the floor. */
  yaw = 0;
  dist = 25;
  readonly riseEnd: number;
  readonly fireStart: number;
  readonly fireEnd: number;
  private readonly rise: THREE.AnimationAction;
  private readonly back: THREE.AnimationAction;
  private readonly aims: THREE.AnimationAction[];
  private readonly aimFps: number;
  private readonly riseFps: number;
  private readonly backFps: number;
  private readonly riseCurve: number[];
  private readonly backCurve: number[];
  private readonly aimNexus: number[];
  private readonly rest: number;

  constructor(
    rig: BodhiArmRig,
    private readonly laser: LaserManifest,
  ) {
    const m = rig.manifest;
    const clip = (n: string): THREE.AnimationClip => {
      const c = rig.clip(n);
      if (!c) throw new Error(`arm ${rig.arm}: laser clip ${n} missing`);
      return c;
    };
    const once = (c: THREE.AnimationClip): THREE.AnimationAction => {
      const a = rig.mixer.clipAction(c);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      return a;
    };
    this.rise = once(clip(laser.clips.rise));
    this.back = once(clip(laser.clips.return));
    const aimClip = clip(laser.clips.aim);
    // Four copies of the aim clip, each held at one pose: the four around the aim point.
    this.aims = [0, 1, 2, 3].map((i) => {
      const c = aimClip.clone();
      c.name = `${aimClip.name}#${i}`;
      return once(c);
    });
    const fps = (n: string): number => m.clips[n]?.fps ?? m.fps;
    this.aimFps = fps(laser.clips.aim);
    this.riseFps = fps(laser.clips.rise);
    this.backFps = fps(laser.clips.return);
    const curve = (n: string): number[] => {
      const v = m[`${n}_nexus_limit`];
      return Array.isArray(v) ? (v as number[]) : [];
    };
    this.riseCurve = curve(laser.clips.rise);
    this.backCurve = curve(laser.clips.return);
    this.aimNexus = curve(laser.clips.aim);
    this.rest = m.nexus_limit;
    this.riseEnd = this.rise.getClip().duration;
    this.fireStart = this.riseEnd + LASER_TIMING.charge + LASER_TIMING.recoil;
    this.fireEnd = this.fireStart + LASER_TIMING.fire;
    this.duration = this.fireEnd + LASER_TIMING.blend + this.back.getClip().duration;
  }

  get returnsAt(): number {
    return this.fireEnd;
  }

  /** The phase at `t` seconds in. */
  phaseAt(t: number): LaserPhase {
    if (t < 0) return 'idle';
    if (t < this.riseEnd) return 'rise';
    if (t < this.riseEnd + LASER_TIMING.charge) return 'charge';
    if (t < this.fireStart) return 'recoil';
    if (t < this.fireEnd) return 'fire';
    if (t < this.duration) return 'return';
    return 'idle';
  }

  start(): void {
    for (const a of [this.rise, this.back, ...this.aims]) {
      a.reset();
      a.paused = true;
      a.setEffectiveWeight(0);
      a.play();
    }
  }

  stop(): void {
    for (const a of [this.rise, this.back, ...this.aims]) a.stop();
  }

  /** Aim-pose weights around (yaw, dist): four [frame index, weight] pairs. */
  aimWeights(): Array<[number, number]> {
    const L = this.laser;
    const [i, u] = gridCell(L.yaws, this.yaw);
    const [j, v] = gridCell(L.dists, this.dist);
    const n = L.yaws.length;
    return [
      [j * n + i, (1 - u) * (1 - v)],
      [j * n + i + 1, u * (1 - v)],
      [(j + 1) * n + i, (1 - u) * v],
      [(j + 1) * n + i + 1, u * v],
    ];
  }

  apply(t: number, weight: number): number {
    const T = LASER_TIMING;
    let wRise = 0;
    let wAim = 0;
    let wBack = 0;
    if (t < this.fireEnd) {
      // The rise, with the poses around the aim point blending in over its last part (the rise ends on
      // the centre aim pose, so the blend only turns the arm toward the player while it arcs).
      const x = smooth01((t - (this.riseEnd - T.riseOverlap)) / T.riseOverlap);
      wRise = 1 - x;
      wAim = x;
      this.rise.time = Math.min(t, this.riseEnd);
    } else {
      const tb = t - this.fireEnd;
      const x = smooth01(tb / T.blend);
      wAim = 1 - x;
      wBack = x;
      this.back.time = Math.max(0, tb - T.blend);
    }
    this.rise.setEffectiveWeight(weight * wRise);
    this.back.setEffectiveWeight(weight * wBack);
    let nexus = 0;
    const ws = this.aimWeights();
    ws.forEach(([frame, w], k) => {
      const a = this.aims[k];
      if (!a) return;
      // Pose i is Blender frame i + 1, which the glTF exporter times at (i + 1) / fps.
      a.time = (frame + 1) / this.aimFps;
      a.setEffectiveWeight(weight * wAim * w);
      nexus += w * (this.aimNexus[frame] ?? this.rest);
    });
    const riseN = slamNexusAt(this.riseCurve, this.riseFps, this.rise.time, this.rest);
    const backN = slamNexusAt(this.backCurve, this.backFps, this.back.time, this.rest);
    return wRise * riseN + wAim * nexus + wBack * backN;
  }
}

/**
 * The laser's gameplay: phases, where it aims, the beam and whether it hits the player. Update once a
 * frame before the arms (it sets the driver's aim), then `afterPose()` once the arms are posed (the
 * fingertip and the beam).
 */
export class BodhiLaser {
  readonly driver: LaserDriver;
  /** World space: where the finger aims (the beam goes from the fingertip through it). */
  readonly aim = new THREE.Vector3();
  /** World space, valid while firing: the beam's ends. */
  readonly beamStart = new THREE.Vector3();
  readonly beamEnd = new THREE.Vector3();
  readonly tip = new THREE.Vector3();
  /** 0..1 through the charge, 0..1 through the recoil (for the effects). */
  charge = 0;
  recoil = 0;
  /** 0..1: the beam's grow-in when it fires, then 1 until it stops. */
  beam = 0;
  /** True on frames the beam touches the player. */
  hitting = false;
  phase: LaserPhase = 'idle';
  private readonly vel = new THREE.Vector3();
  private readonly tipBone: THREE.Object3D;
  private readonly knuckleBone: THREE.Object3D | null;
  /** World space: the finger's line, knuckle to tip (unit). */
  readonly fingerDir = new THREE.Vector3();
  private readonly knuckle = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly inv = new THREE.Matrix4();

  /**
   * @param floorY world height of the floor
   * @param metresPerUnit metres per world unit (1 in the game; the figure's game scale in the viewer)
   */
  constructor(
    private readonly rig: BodhiArmRig,
    private readonly laser: LaserManifest,
    private readonly floorY: number,
    private readonly metresPerUnit = 1,
  ) {
    this.driver = new LaserDriver(rig, laser);
    rig.addDriver(this.driver);
    const tip = rig.root.getObjectByName(laser.tip_node);
    if (!tip) throw new Error(`arm ${rig.arm}: no fingertip bone ${laser.tip_node}`);
    this.tipBone = tip;
    this.knuckleBone = laser.knuckle_node
      ? (rig.root.getObjectByName(laser.knuckle_node) ?? null)
      : null;
  }

  static fromRig(rig: BodhiArmRig, floorY: number, metresPerUnit = 1): BodhiLaser | null {
    const laser = rig.manifest['laser'] as LaserManifest | undefined;
    return laser ? new BodhiLaser(rig, laser, floorY, metresPerUnit) : null;
  }

  private get u(): number {
    return 1 / this.metresPerUnit; // world units per metre
  }

  /** The player's aim point (their middle) for a feet position. */
  private playerAim(player: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(player).setY(this.floorY + this.laser.aim_height * this.u);
  }

  /** Sets the driver's yaw/distance for a world aim point (in the figure's own frame). */
  private aimAt(world: THREE.Vector3, reach = 1): void {
    this.rig.root.updateWorldMatrix(true, false);
    this.inv.copy(this.rig.root.matrixWorld).invert();
    const p = this.tmp2.copy(world).applyMatrix4(this.inv);
    const [cx, cz] = this.laser.centre;
    const dx = p.x - cx;
    const dz = p.z - cz;
    this.driver.yaw = THREE.MathUtils.radToDeg(Math.atan2(dx, dz));
    this.driver.dist = Math.hypot(dx, dz) * this.laser.game_scale * reach;
  }

  /** Before the arms update: phases and the aim. `player` is the player's feet, in world space. */
  update(dt: number, player: THREE.Vector3): void {
    const T = LASER_TIMING;
    const K = LASER_TUNING;
    const t = this.rig.actionName === 'laser' ? this.rig.actionProgress : -1;
    const was = this.phase;
    this.phase = this.driver.phaseAt(t);
    const target = this.playerAim(player, this.tmp);
    if (this.phase === 'idle') {
      this.aim.copy(target);
      this.vel.set(0, 0, 0);
      this.charge = this.recoil = this.beam = 0;
      this.hitting = false;
      return;
    }
    if (this.phase === 'rise' && was === 'idle') this.aim.copy(target);
    const d = this.driver;
    if (this.phase === 'rise' || this.phase === 'charge') {
      // Track closely (a critically damped follower).
      const w = K.chargeFollow;
      const acc = this.tmp2
        .copy(target)
        .sub(this.aim)
        .multiplyScalar(w * w)
        .addScaledVector(this.vel, -2 * w);
      this.vel.addScaledVector(acc, dt);
      this.aim.addScaledVector(this.vel, dt);
    } else if (this.phase === 'recoil') {
      this.vel.set(0, 0, 0); // the aim holds where the player was: the tell
    } else if (this.phase === 'fire') {
      // Chase: steer toward the player, the ground speed capped below a run.
      const w = K.fireFollow;
      const want = this.tmp2.copy(target).sub(this.aim).multiplyScalar(w);
      const cap = K.fireSpeed * this.u;
      if (want.length() > cap) want.setLength(cap);
      this.vel.lerp(want, Math.min(1, dt * 10));
      this.aim.addScaledVector(this.vel, dt);
    }
    this.charge =
      this.phase === 'charge'
        ? (t - d.riseEnd) / T.charge
        : this.phase === 'recoil' || this.phase === 'fire'
          ? 1
          : 0;
    this.recoil = this.phase === 'recoil' ? (t - d.riseEnd - T.charge) / T.recoil : 0;
    // Recoil: the finger draws back and up (aim stretched further), then snaps back as it fires.
    const sinceFire0 = t - d.fireStart;
    const pull =
      this.phase === 'recoil'
        ? smooth01(this.recoil / 0.3)
        : this.phase === 'fire'
          ? 1 - smooth01(sinceFire0 / 0.1) // the release: a fast push forward as it fires, not a jump
          : 0;
    this.aimAt(this.aim, 1 + (K.recoilReach - 1) * pull);
    const sinceFire = t - d.fireStart;
    this.beam =
      this.phase === 'fire'
        ? smooth01(sinceFire / K.grow) * (1 - smooth01((sinceFire - T.fire + 0.15) / 0.15))
        : 0;
  }

  /** After the arms are posed: the fingertip, the beam's ends and the hit test. */
  afterPose(player: THREE.Vector3): void {
    this.tipBone.updateWorldMatrix(true, false);
    this.tip.set(0, this.laser.tip_length, 0).applyMatrix4(this.tipBone.matrixWorld);
    // The finger's line: from the index knuckle through the fingertip (the aim poses point it at the aim).
    if (this.knuckleBone) {
      this.knuckleBone.getWorldPosition(this.knuckle);
      this.fingerDir.copy(this.tip).sub(this.knuckle).normalize();
    } else {
      this.fingerDir.copy(this.aim).sub(this.tip).normalize();
    }
    this.hitting = false;
    if (this.beam <= 0) return;
    const K = LASER_TUNING;
    this.beamStart.copy(this.tip);
    const dir = this.tmp.copy(this.fingerDir);
    // On to the floor (or out to the max length).
    let len = K.maxLength * this.u;
    if (dir.y < -1e-4) len = Math.min(len, (this.floorY - this.tip.y) / dir.y);
    this.beamEnd.copy(this.tip).addScaledVector(dir, len * this.beam);
    // Hit: the beam (a segment) against the player's capsule (feet to head).
    const head = this.tmp2.copy(player).setY(player.y + K.playerHeight * this.u);
    const gap = segmentGap(this.beamStart, this.beamEnd, player, head);
    this.hitting = gap < (K.beamRadius + K.playerRadius) * this.u;
  }
}

/** Closest distance between segments ab and cd. */
export function segmentGap(
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  d: THREE.Vector3,
): number {
  const d1x = b.x - a.x,
    d1y = b.y - a.y,
    d1z = b.z - a.z;
  const d2x = d.x - c.x,
    d2y = d.y - c.y,
    d2z = d.z - c.z;
  const rx = a.x - c.x,
    ry = a.y - c.y,
    rz = a.z - c.z;
  const aa = d1x * d1x + d1y * d1y + d1z * d1z;
  const ee = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0;
  let t = 0;
  if (aa <= 1e-12 && ee <= 1e-12) return Math.hypot(rx, ry, rz);
  if (aa <= 1e-12) {
    t = Math.min(1, Math.max(0, f / ee));
  } else {
    const cc = d1x * rx + d1y * ry + d1z * rz;
    if (ee <= 1e-12) {
      s = Math.min(1, Math.max(0, -cc / aa));
    } else {
      const bb = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = aa * ee - bb * bb;
      s = den !== 0 ? Math.min(1, Math.max(0, (bb * f - cc * ee) / den)) : 0;
      t = (bb * s + f) / ee;
      if (t < 0) {
        t = 0;
        s = Math.min(1, Math.max(0, -cc / aa));
      } else if (t > 1) {
        t = 1;
        s = Math.min(1, Math.max(0, (bb - cc) / aa));
      }
    }
  }
  const px = a.x + d1x * s - (c.x + d2x * t);
  const py = a.y + d1y * s - (c.y + d2y * t);
  const pz = a.z + d1z * s - (c.z + d2z * t);
  return Math.hypot(px, py, pz);
}
