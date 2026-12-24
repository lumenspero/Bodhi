import { PAWN_MARCH } from '../game/config';

/**
 * Procedural pawn march (M6.2). No rig. The walk is how you walk a heavy barrel: tip onto one base
 * edge, turn about that grounded edge so the far side swings forward, set it down, then do the same on
 * the other edge. The grounded edge never moves while the pawn stands on it, so the pawn never slides.
 * Stagger holds still and leans back about the leading base edge. Death cracks, falls backward and
 * fades. Spawn rises from below the floor. Pure logic, no rendering.
 */
export type PawnState = 'spawning' | 'marching' | 'staggered' | 'dying' | 'gone';

export interface PawnPose {
  /** Centre of the base on the floor, metres. */
  x: number;
  z: number;
  /** Unit direction of travel in the floor plane (towards the player at the last step). */
  headX: number;
  headZ: number;
  /** Yaw of the body about the vertical axis, radians: its facing's angle from +Z. */
  yaw: number;
  /** Forward tilt about the leading base edge, radians (stagger, death). Negative leans back. */
  tilt: number;
  /** Height of the base above the floor, metres. Negative while rising. */
  rise: number;
  /** Opacity, 1 until the death fade. */
  alpha: number;
  /** Walk: lean onto the grounded edge, radians. Its sign is the side (+1 right, -1 left). */
  roll: number;
  /** Walk: the grounded base edge the body pivots on, and which side of the body it is. */
  contactX: number;
  contactZ: number;
  side: 1 | -1;
  /** 1 when the pawn pivots on its leading base edge (stagger, death); 0 otherwise. */
  edge: number;
}

export interface Point {
  x: number;
  z: number;
}

const DEG = Math.PI / 180;
const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));
const ease = (t: number): number => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class PawnMarch {
  state: PawnState = 'spawning';
  /** Set once the pawn is within reach of the player; it finishes its step and stops. */
  reached = false;
  hp: number;
  readonly pose: PawnPose;
  private stepT = 0;
  private stateT = 0;
  private yaw0 = 0;
  private yaw1 = 0;
  private stopped = false;
  /** Set down where it is: the lean it had when it began to drop, and seconds since. Null: walking. */
  private drop: { lean: number; seconds: number } | null = null;
  /** Spawn rise progress, 0 to 1 (eased into the height). */
  private spawnK = 0;
  /**
   * While spawning: the highest the pawn's top may be above the floor (metres), e.g. under a hand
   * lifting off the spot. The rise waits below it; Infinity lets it rise freely.
   */
  riseCeiling = Infinity;

  constructor(x: number, z: number, hp: number, target: Point) {
    this.hp = hp;
    this.pose = {
      x,
      z,
      headX: 0,
      headZ: 1,
      yaw: 0,
      tilt: 0,
      rise: -PAWN_MARCH.spawnDepth,
      alpha: 1,
      roll: 0,
      contactX: x,
      contactZ: z,
      side: 1,
      edge: 0,
    };
    this.aimHeading(target);
    this.pose.yaw = Math.atan2(this.pose.headX, this.pose.headZ);
  }

  get removed(): boolean {
    return this.state === 'gone';
  }

  /** Pushes a standing pawn (walking, staggered or spawning) by a displacement, keeping its grounded edge
   * with it so the walk stays attached. Dying pawns are not pushed. */
  nudge(dx: number, dz: number): void {
    if (this.state === 'dying' || this.state === 'gone') return;
    this.pose.x += dx;
    this.pose.z += dz;
    this.pose.contactX += dx;
    this.pose.contactZ += dz;
  }

  /** Whether the pawn takes part in collisions: it is on the floor and not dying. */
  get solid(): boolean {
    return this.state === 'marching' || this.state === 'staggered';
  }

  /** Takes one hit. A hit that does not kill staggers the pawn; the last HP kills it. */
  hit(): 'stagger' | 'dying' | 'ignored' {
    if (this.state === 'dying' || this.state === 'gone') return 'ignored';
    this.drop = null;
    if (this.state === 'spawning') this.pose.rise = 0;
    this.pose.roll = 0;
    this.hp -= 1;
    this.stateT = 0;
    this.pose.edge = 1;
    if (this.hp <= 0) {
      this.state = 'dying';
      return 'dying';
    }
    this.state = 'staggered';
    return 'stagger';
  }

  update(dt: number, target: Point): void {
    if (this.state === 'gone') return;
    this.stateT += dt;
    if (this.state === 'spawning') this.updateSpawn(dt, target);
    else if (this.state === 'staggered') this.updateStagger(target);
    else if (this.state === 'dying') this.updateDying();
    else this.updateMarch(dt, target);
  }

  /**
   * Drops a walking pawn flat, in place of `update`: it falls back onto its base about the edge it is
   * tipped on, faster and faster, and then stands. The next `update` starts a new step from there.
   */
  rest(dt: number): void {
    if (this.state !== 'marching') return;
    this.drop ??= { lean: Math.abs(this.pose.roll), seconds: 0 };
    this.drop.seconds += dt;
    const k = clamp01(this.drop.seconds / PAWN_MARCH.dropSeconds);
    this.placeOnEdge(this.drop.lean * (1 - k * k), this.pose.yaw);
  }

  /** Points the direction of travel at the target. The body's yaw follows through the pivots. */
  private aimHeading(target: Point): void {
    const dx = target.x - this.pose.x;
    const dz = target.z - this.pose.z;
    const d = Math.hypot(dx, dz);
    if (d > 1e-6) {
      this.pose.headX = dx / d;
      this.pose.headZ = dz / d;
    }
  }

  private startMarch(target: Point): void {
    this.state = 'marching';
    this.pose.rise = 0;
    this.pose.tilt = 0;
    this.pose.roll = 0;
    this.pose.edge = 0;
    this.pose.side = 1;
    this.stepT = 0;
    this.beginStep(target);
  }

  /**
   * Starts a step with the pawn flat: picks the grounded edge on this step's side and how far to turn
   * about it. The turn swings the body so it ends facing a little past the heading on this side, so the
   * yaw zigzags around the heading. A turn is only ever in the swinging direction (forward), so a pawn
   * turning towards the player turns more on one side's steps and less on the other's.
   */
  private beginStep(target: Point): void {
    const R = PAWN_MARCH.pivotOffset;
    const s = this.pose.side;
    const y = this.pose.yaw;
    this.aimHeading(target);
    this.pose.contactX = this.pose.x + s * R * Math.cos(y);
    this.pose.contactZ = this.pose.z - s * R * Math.sin(y);
    const half = (PAWN_MARCH.pivotDeg * DEG) / 2;
    const heading = Math.atan2(this.pose.headX, this.pose.headZ);
    const want = s * wrap(heading + s * half - y);
    this.yaw0 = y;
    this.yaw1 = y + s * Math.min(Math.max(want, 0), 3 * half);
  }

  /** Places the body for a point u (0..1) through the current step. */
  private applyStep(u: number): void {
    // Tip onto the edge, turn about it, set down. The phases overlap so the motion stays continuous.
    const phi =
      PAWN_MARCH.rollDeg * DEG * (ease(clamp01(u / 0.3)) - ease(clamp01((u - 0.7) / 0.3)));
    const yaw = lerp(this.yaw0, this.yaw1, ease(clamp01((u - 0.15) / 0.7)));
    this.placeOnEdge(phi, yaw);
  }

  /** Puts the body at a lean on its grounded edge, facing `yaw`. */
  private placeOnEdge(phi: number, yaw: number): void {
    const R = PAWN_MARCH.pivotOffset;
    const s = this.pose.side;
    // The base centre hangs off the grounded edge, on the far side, drawn in a little by the lean.
    const hx = -s * R * Math.cos(phi);
    this.pose.x = this.pose.contactX + hx * Math.cos(yaw);
    this.pose.z = this.pose.contactZ - hx * Math.sin(yaw);
    this.pose.yaw = yaw;
    this.pose.roll = s * phi;
  }

  private updateSpawn(dt: number, target: Point): void {
    const depth = PAWN_MARCH.spawnDepth;
    let k = clamp01(this.spawnK + dt / PAWN_MARCH.spawnRiseSeconds);
    if (depth * ease(k) > this.riseCeiling) {
      // Rise only as far as the ceiling allows (never sink back): the largest k under it.
      let lo = this.spawnK;
      let hi = k;
      for (let i = 0; i < 12; i += 1) {
        const mid = (lo + hi) / 2;
        if (depth * ease(mid) > this.riseCeiling) hi = mid;
        else lo = mid;
      }
      k = lo;
    }
    this.spawnK = k;
    this.pose.rise = -depth * (1 - ease(k));
    this.pose.tilt = 0;
    if (k >= 1) this.startMarch(target);
  }

  private updateStagger(target: Point): void {
    const k = clamp01(this.stateT / 0.15);
    this.pose.tilt = PAWN_MARCH.staggerTiltDeg * DEG * ease(k);
    if (this.stateT >= PAWN_MARCH.staggerSeconds) this.startMarch(target);
  }

  private updateDying(): void {
    const crack = PAWN_MARCH.deathCrackSeconds;
    const fall = PAWN_MARCH.deathFallSeconds;
    const fade = PAWN_MARCH.deathFadeSeconds;
    const t = this.stateT;
    if (t < crack) {
      this.pose.tilt = Math.sin(t * 90) * 2 * DEG;
      return;
    }
    this.pose.tilt = -90 * DEG * ease(clamp01((t - crack) / fall));
    const g = clamp01((t - crack - fall) / fade);
    this.pose.alpha = 1 - g;
    if (g >= 1) this.state = 'gone';
  }

  private updateMarch(dt: number, target: Point): void {
    if (this.stopped) return;
    if (this.drop) {
      // Up from a rest: a new step, on the other edge.
      this.placeOnEdge(0, this.pose.yaw);
      this.drop = null;
      this.stepT = 0;
      this.pose.side = this.pose.side === 1 ? -1 : 1;
      this.beginStep(target);
    }
    if (Math.hypot(target.x - this.pose.x, target.z - this.pose.z) <= PAWN_MARCH.reachRadius) {
      this.reached = true;
    }
    const T = PAWN_MARCH.stepSeconds;
    this.stepT += dt;
    while (this.stepT >= T) {
      // The step ends flat: settle it, then start the next on the other edge (unless it has arrived).
      this.applyStep(1);
      this.stepT -= T;
      if (this.reached) {
        this.stopped = true;
        return;
      }
      this.pose.side = this.pose.side === 1 ? -1 : 1;
      this.beginStep(target);
    }
    this.applyStep(this.stepT / T);
  }
}

/**
 * Pushes overlapping pawns apart. Each pawn is a disc of PAWN_MARCH.bodyRadius around its base centre;
 * two solid pawns closer than two radii share the overlap equally. A few passes settle clusters.
 */
export function resolvePawnCollisions(pawns: PawnMarch[], passes = 3): void {
  const minDist = 2 * PAWN_MARCH.bodyRadius;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < pawns.length; i++) {
      const a = pawns[i];
      if (!a?.solid) continue;
      for (let j = i + 1; j < pawns.length; j++) {
        const b = pawns[j];
        if (!b?.solid) continue;
        const dx = b.pose.x - a.pose.x;
        const dz = b.pose.z - a.pose.z;
        const d = Math.hypot(dx, dz);
        if (d >= minDist) continue;
        // Coincident centres: push along an arbitrary fixed direction.
        const nx = d > 1e-6 ? dx / d : 1;
        const nz = d > 1e-6 ? dz / d : 0;
        const push = (minDist - d) / 2;
        a.nudge(-nx * push, -nz * push);
        b.nudge(nx * push, nz * push);
      }
    }
  }
}
