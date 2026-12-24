import { handGap, type Capsule } from './hand-capsules';

/**
 * Bodhi's arm idle at runtime (M3.3): which activity level each arm is in, and how far each arm yields.
 * Pure logic with no three.js, so the rules can be unit tested. The rules are in docs/arm_motion_rules.md:
 *
 * - Three levels per arm: passive, mid and dynamic. Every arm always plays passive; an active window
 *   blends mid or dynamic in with weight sin²(π t), so each window starts and ends on passive.
 * - Independent timers: each arm alternates a passive gap and an active window of random length.
 * - No two neighbouring arms are active together, and at most three arms are active at once.
 *   A window that would break either rule slides later, until the clash ends.
 * - Held arms (a slam in progress) count as active, so their neighbours stay passive.
 * - Seeded RNG, so a seed always gives the same schedule.
 *
 * The yield solver is the live version of the Blender yield pass: when two hands come close, the
 * more active arm scales its sway toward its rest-spread pose until they clear.
 */

/** Arm indices left to right, as seen from the front. Neighbours are adjacent entries. */
export const ARM_ORDER = [4, 1, 2, 3, 0] as const;
export const ARM_COUNT = 5;

export type Level = 'passive' | 'mid' | 'dynamic';
export const LEVELS: readonly Level[] = ['passive', 'mid', 'dynamic'];

/** Timing in seconds (the Blender rules are in frames at 24 fps). */
export interface IdleTiming {
  /** Passive gap between windows. */
  passiveGap: readonly [number, number];
  /** Mid window length. */
  mid: readonly [number, number];
  /** Dynamic window length. */
  dynamic: readonly [number, number];
  /** Share of windows that are dynamic. */
  dynamicShare: number;
  /** Most arms active at once. */
  maxActive: number;
  /** A blocked window retries after this long. */
  retry: number;
  /** How long a window takes to fade out when it is cut short (a neighbour slams). */
  cutFade: number;
  /** How fast a forced level eases in and out, in weight per second. */
  forceRate: number;
  /**
   * Windows are decided this long before they start, so the yield planner can see them coming. The arm
   * counts as active (for the neighbour and count rules) from the moment its window is decided.
   */
  lead: number;
  /**
   * Whether mid counts as active for the neighbour and count rules. Off: "active" is reserved for
   * dynamic idle and actions (attacks); mid is ordinary idle and may run next to anything.
   */
  midIsActive: boolean;
}

const F = 1 / 24;
export const IDLE_TIMING: IdleTiming = {
  passiveGap: [60 * F, 240 * F],
  mid: [144 * F, 240 * F],
  dynamic: [192 * F, 336 * F],
  dynamicShare: 0.5,
  maxActive: 3,
  retry: 0.25,
  cutFade: 0.6,
  forceRate: 1,
  lead: 1.5,
  midIsActive: false,
};

/** Arms next to `arm` in the row. */
export function neighboursOf(arm: number): number[] {
  const at = ARM_ORDER.indexOf(arm as (typeof ARM_ORDER)[number]);
  if (at < 0) throw new Error(`unknown arm ${arm}`);
  const out: number[] = [];
  const left = ARM_ORDER[at - 1];
  const right = ARM_ORDER[at + 1];
  if (left !== undefined) out.push(left);
  if (right !== undefined) out.push(right);
  return out;
}

/** Small seeded RNG (mulberry32), uniform in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Window {
  level: Exclude<Level, 'passive'>;
  /** When it was decided (it counts as active from here); it starts `lead` seconds later. */
  decided: number;
  start: number;
  length: number;
  /** Set when the window is cut short: fade from `cutFrom` weight to 0 starting at `cutAt`. */
  cutAt?: number;
  cutFrom?: number;
}

interface ArmSlot {
  window: Window | null;
  /** When the passive gap ends and the arm may start a window. */
  nextAt: number;
  held: boolean;
  forced: Level | null;
  /** Eased weights while a level is forced. */
  forcedMid: number;
  forcedDynamic: number;
}

export interface ArmWeights {
  mid: number;
  dynamic: number;
}

/** The arm's current level: the level of its window (or forced level), else passive. */
export interface ArmIdleView extends ArmWeights {
  level: Level;
  /** True while the arm counts as active for the neighbour and count rules. */
  active: boolean;
  held: boolean;
  forced: Level | null;
  /** Seconds until the window ends, or until the passive gap ends. */
  remaining: number;
}

export class IdleScheduler {
  time = 0;
  private rng: () => number;
  private readonly slots: ArmSlot[];

  constructor(
    seed: number,
    private readonly timing: IdleTiming = IDLE_TIMING,
  ) {
    this.rng = mulberry32(seed);
    this.slots = Array.from({ length: ARM_COUNT }, () => ({
      window: null,
      nextAt: 0,
      held: false,
      forced: null,
      forcedMid: 0,
      forcedDynamic: 0,
    }));
    // Staggered starts: each arm begins part way into a passive gap.
    for (const slot of this.slots) slot.nextAt = this.between(this.timing.passiveGap) * this.rng();
  }

  /** Starts again from a new seed, all arms passive. Held and forced flags are kept. */
  reseed(seed: number): void {
    this.rng = mulberry32(seed);
    for (const slot of this.slots) {
      slot.window = null;
      slot.nextAt = this.time + this.between(this.timing.passiveGap) * this.rng();
    }
  }

  private between(range: readonly [number, number]): number {
    return range[0] + (range[1] - range[0]) * this.rng();
  }

  private slot(arm: number): ArmSlot {
    const slot = this.slots[arm];
    if (!slot) throw new Error(`unknown arm ${arm}`);
    return slot;
  }

  /** Window weight at time t: sin²(π u) over the window, or its fade when cut short. */
  private windowWeight(w: Window, t: number): number {
    const u = (t - w.start) / w.length;
    if (u <= 0 || u >= 1) return 0;
    const base = Math.sin(Math.PI * u) ** 2;
    if (w.cutAt === undefined || t < w.cutAt) return base;
    const k = Math.min(1, (t - w.cutAt) / this.timing.cutFade);
    const from = w.cutFrom ?? base;
    return from * (1 - k) * (1 - k);
  }

  private windowEnd(w: Window): number {
    return w.cutAt !== undefined
      ? Math.min(w.start + w.length, w.cutAt + this.timing.cutFade)
      : w.start + w.length;
  }

  private countsActive(level: Level): boolean {
    return level === 'dynamic' || (level === 'mid' && this.timing.midIsActive);
  }

  /**
   * Counts as active for the neighbour and count rules: held for an action, or in (or forced to) a
   * dynamic window. Mid counts too only if `midIsActive` is set.
   */
  isActive(arm: number): boolean {
    const s = this.slot(arm);
    if (s.held) return true;
    if (s.window && this.countsActive(s.window.level)) return true;
    if (s.forced !== null && this.countsActive(s.forced)) return true;
    return s.forcedDynamic > 0.01 || (this.timing.midIsActive && s.forcedMid > 0.01);
  }

  /** In any window (mid or dynamic), held, or forced: the arm is busy and cannot start another. */
  busy(arm: number): boolean {
    const s = this.slot(arm);
    return s.held || s.window !== null || s.forced !== null;
  }

  activeCount(): number {
    let n = 0;
    for (let k = 0; k < ARM_COUNT; k++) if (this.isActive(k)) n++;
    return n;
  }

  /**
   * May this arm start a window of `level` now? Not if it is busy. An active level (dynamic) also needs
   * no active neighbour and room under the active limit; mid needs neither, unless midIsActive.
   */
  canStart(arm: number, level: Exclude<Level, 'passive'> = 'dynamic'): boolean {
    if (this.busy(arm)) return false;
    if (!this.countsActive(level)) return true;
    if (neighboursOf(arm).some((n) => this.isActive(n))) return false;
    return this.activeCount() < this.timing.maxActive;
  }

  /** Holds an arm out of the idle (a slam): its window is cut, and it counts as active. */
  setHeld(arm: number, held: boolean): void {
    const s = this.slot(arm);
    if (held && !s.held) this.cut(arm);
    s.held = held;
    if (!held) s.nextAt = this.time + this.between(this.timing.passiveGap);
  }

  /** Ends an arm's window early only if it counts as active (a neighbour is about to act). */
  cutActive(arm: number): void {
    const w = this.slot(arm).window;
    if (w && this.countsActive(w.level)) this.cut(arm);
  }

  /** Ends an arm's window early with a short fade. */
  cut(arm: number): void {
    const s = this.slot(arm);
    const w = s.window;
    if (!w || w.cutAt !== undefined) return;
    w.cutFrom = this.windowWeight(w, this.time);
    w.cutAt = this.time;
  }

  /** Forces a level for debugging (null returns the arm to its schedule). Ignores the rules. */
  force(arm: number, level: Level | null): void {
    const s = this.slot(arm);
    s.forced = level;
    if (level !== null) this.cut(arm);
    else s.nextAt = this.time + this.between(this.timing.passiveGap) * 0.5;
  }

  update(dt: number): void {
    this.time += dt;
    const t = this.time;
    // Shuffled each update, so no arm always gets first pick when two want to start together.
    const order: number[] = [...ARM_ORDER];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      const a = order[i] as number;
      order[i] = order[j] as number;
      order[j] = a;
    }
    for (const arm of order) {
      const s = this.slot(arm);
      const ease = this.timing.forceRate * dt;
      const wantMid = s.forced === 'mid' ? 1 : 0;
      const wantDyn = s.forced === 'dynamic' ? 1 : 0;
      s.forcedMid +=
        Math.sign(wantMid - s.forcedMid) * Math.min(ease, Math.abs(wantMid - s.forcedMid));
      s.forcedDynamic +=
        Math.sign(wantDyn - s.forcedDynamic) * Math.min(ease, Math.abs(wantDyn - s.forcedDynamic));

      if (s.window && t >= this.windowEnd(s.window)) {
        s.nextAt = this.windowEnd(s.window) + this.between(this.timing.passiveGap);
        s.window = null;
      }
      if (s.window || s.held || s.forced !== null || t < s.nextAt) continue;
      let level: Exclude<Level, 'passive'> =
        this.rng() < this.timing.dynamicShare ? 'dynamic' : 'mid';
      if (!this.canStart(arm, level)) {
        // A dynamic window blocked by a neighbour becomes a mid one, if mid is free to start.
        if (level === 'dynamic' && this.canStart(arm, 'mid')) level = 'mid';
        else {
          s.nextAt = t + this.timing.retry; // slide: try again shortly
          continue;
        }
      }
      s.window = {
        level,
        decided: t,
        start: t + this.timing.lead,
        length: this.between(this.timing[level]),
      };
    }
  }

  weights(arm: number): ArmWeights {
    return this.weightsAt(arm, this.time);
  }

  /**
   * Weights at time t, from what is decided now (the yield planner looks ahead with this). Windows are
   * decided `lead` seconds before they start, so the next `lead` seconds are fully known.
   */
  weightsAt(arm: number, t: number): ArmWeights {
    const s = this.slot(arm);
    let mid = s.forcedMid;
    let dynamic = s.forcedDynamic;
    if (s.window) {
      const w = this.windowWeight(s.window, t);
      if (s.window.level === 'mid') mid = Math.max(mid, w);
      else dynamic = Math.max(dynamic, w);
    }
    const sum = mid + dynamic;
    if (sum > 1) {
      mid /= sum;
      dynamic /= sum;
    }
    return { mid, dynamic };
  }

  view(arm: number): ArmIdleView {
    const s = this.slot(arm);
    const { mid, dynamic } = this.weights(arm);
    const started = s.window !== null && this.time >= s.window.start;
    const level: Level = s.forced ?? (s.window && started ? s.window.level : 'passive');
    const remaining = s.window
      ? this.windowEnd(s.window) - this.time
      : Math.max(0, s.nextAt - this.time);
    return {
      level,
      mid,
      dynamic,
      active: this.isActive(arm),
      held: s.held,
      forced: s.forced,
      remaining,
    };
  }
}

/** How lively an arm is right now, for deciding who yields: passive 0, mid 1, dynamic 2, slam 3. */
export function activityScore(w: ArmWeights, slamming: boolean): number {
  return slamming ? 3 : w.mid + 2 * w.dynamic;
}

export interface YieldTiming {
  /** Gap (scene units) under which hands count as close: the amber band. */
  margin: number;
  /** The plan keeps hands at least margin + buffer apart. */
  buffer: number;
  /** Plan sample spacing and how far ahead it looks, in seconds. */
  planStep: number;
  horizon: number;
  /** Smoothing half-width in seconds: min filter, then box average, as in the Blender pass. */
  smooth: number;
  /** Fastest change of the live sway scale, per second, easing off and getting sway back. */
  rateDown: number;
  rateUp: number;
  /** Activity difference below which both arms yield. */
  tie: number;
  /** Time constant of the low-pass on the plan target, in seconds. */
  targetLag: number;
  /** The same for easing off: short, as this is the safe direction, but enough to take the step out. */
  easeLag: number;
  /** A new plan leaves this much of the near future as the last plan had it, then crossfades in over blendIn. */
  keepAhead: number;
  blendIn: number;
}

export const YIELD_TIMING: YieldTiming = {
  // Capsules enclose the skin (radius = farthest vertex), so these gaps are real air between meshes.
  margin: 0.015,
  buffer: 0.015,
  planStep: 0.15,
  horizon: 1.35,
  smooth: 0.3,
  rateDown: 8,
  rateUp: 3,
  tie: 0.15,
  targetLag: 0.15,
  easeLag: 0.08,
  keepAhead: 0.25,
  blendIn: 0.15,
};

export interface PairGap {
  a: number;
  b: number;
  /** Closest hand-to-hand gap (negative when overlapping). */
  gap: number;
}

/**
 * One arm as the yield planner sees it, at a time `dt` seconds from now (dt may be negative).
 * `at(dt)` poses the arm's clips for that moment; `pose(s)` then applies sway scale s (1 = full idle
 * sway, 0 = rest-spread pose) and returns its hand capsules. Neither may change the live state for good.
 */
export interface PlanArm {
  readonly arm: number;
  at(dt: number): void;
  pose(scale: number): readonly Capsule[];
  /** An action that must land: never yields; the other arm yields instead. */
  locked(dt: number): boolean;
  /** How lively the arm is (activityScore); the livelier arm yields first. */
  activity(dt: number): number;
  /** Most sway the arm may have (eased to 0 to clear the stage for an action). */
  cap(dt: number): number;
}

export interface PlanResult {
  /** Arms predicted to touch even fully held (fingers alone), with when: the caller should calm them. */
  unresolved: Array<{ arm: number; dt: number }>;
}

/**
 * Live version of the Blender yield pass (avoid_collisions.py), run a little ahead of time. The clips
 * are deterministic and the schedule decides windows ahead, so the poses over the next second and a
 * half are known. Every planStep the planner samples them, finds the sway each arm needs at each
 * sample (the livelier arm of a close pair eases back first, keeping as much sway as stays clear; the
 * other only if that is not enough; never a locked arm), then smooths the result over time with a min
 * filter and a box average of the same width. The smoothed plan is never above what any nearby sample
 * needed, so arms ease off ahead of time instead of snapping. The live scale follows the plan at a
 * limited rate.
 */
export class YieldPlanner {
  readonly scale: number[] = Array.from({ length: ARM_COUNT }, () => 1);
  /** Low-passed plan target per arm. */
  private readonly target: number[] = Array.from({ length: ARM_COUNT }, () => 1);
  private planStart = 0;
  private planValues: number[][] = Array.from({ length: ARM_COUNT }, () => []);
  /** The plan before the current one, and when the current one took over. */
  private prevStart = 0;
  private prevValues: number[][] = Array.from({ length: ARM_COUNT }, () => []);
  private committedAt = -Infinity;
  /** Arms the live guard moved: they hold there until a plan started after the move takes over. */
  private readonly pinned = new Map<number, { value: number; at: number }>();
  private lastPlan = -Infinity;

  constructor(private readonly timing: YieldTiming = YIELD_TIMING) {}

  reset(): void {
    this.scale.fill(1);
    this.planValues = Array.from({ length: ARM_COUNT }, () => []);
    this.prevValues = Array.from({ length: ARM_COUNT }, () => []);
    this.lastPlan = -Infinity;
    this.running = null;
    this.pinned.clear();
  }

  /** True when a new plan is due at time `now`. */
  due(now: number): boolean {
    return now - this.lastPlan >= this.timing.planStep - 1e-9;
  }

  /** Forces a new plan on the next frame (after an action starts, a reseed or a near miss). */
  invalidate(): void {
    this.lastPlan = -Infinity;
    this.running = null;
  }

  /** Plans in one go (tests, and when there is no frame budget to spread it over). */
  plan(now: number, arms: readonly PlanArm[]): PlanResult {
    const it = this.planSteps(now, arms, () => now);
    let r = it.next();
    while (!r.done) r = it.next();
    return r.value;
  }

  private running: Generator<void, PlanResult, void> | null = null;

  /** True while a plan is being built over several frames. */
  get busy(): boolean {
    return this.running !== null;
  }

  /**
   * Builds a plan a slice at a time, so no single frame pays for all of it. Call begin() when a plan is
   * due, then work() every frame until it returns the result. Samples are in absolute time, so a plan may
   * span frames; `clock` gives the present at each slice, and `settle` puts the rigs back after each slice.
   */
  begin(now: number, arms: readonly PlanArm[], clock: () => number): void {
    this.running = this.planSteps(now, arms, clock);
  }

  /**
   * Holds an arm at `value` (the live guard just moved it there) until a plan begun after this moment is
   * committed. Without this the old plan would pull it straight back into the touch it escaped.
   */
  pin(arm: number, value: number, now: number): void {
    this.pinned.set(arm, { value, at: now });
    this.invalidate();
  }

  work(budgetMs: number, settle: () => void): PlanResult | null {
    if (!this.running) return null;
    const start = performance.now();
    let r = this.running.next();
    while (!r.done && performance.now() - start < budgetMs) r = this.running.next();
    settle();
    if (!r.done) return null;
    this.running = null;
    return r.value;
  }

  private planBegunAtCommit = -Infinity;

  private *planSteps(
    now: number,
    arms: readonly PlanArm[],
    clock: () => number,
  ): Generator<void, PlanResult, void> {
    this.planBegunAtCommit = clock();
    const t = this.timing;
    const want = t.margin + t.buffer;
    const w = Math.max(0, Math.round(t.smooth / t.planStep));
    const n = Math.round(t.horizon / t.planStep);
    const first = -w;
    const last = n + w;
    const need: number[][] = arms.map(() => []);
    const unresolved: PlanResult['unresolved'] = [];

    const live = arms.map((a) => this.scale[a.arm] ?? 1);
    const rel = (i: number): number => now + i * t.planStep - clock();
    for (let i = first; i <= last; i++) {
      yield;
      const dt = rel(i);
      const cur = new Map<number, number>();
      const caps = new Map<number, readonly Capsule[]>();
      for (const a of arms) {
        a.at(dt);
        const s0 = a.locked(dt) ? 1 : Math.max(0, Math.min(1, a.cap(dt)));
        cur.set(a.arm, s0);
        caps.set(a.arm, a.pose(s0));
      }
      const gapOf = (a: PlanArm, b: PlanArm): number =>
        handGap(caps.get(a.arm) ?? [], caps.get(b.arm) ?? []).gap;
      const setScale = (a: PlanArm, v: number): void => {
        cur.set(a.arm, v);
        caps.set(a.arm, a.pose(v));
      };
      for (let x = 0; x < arms.length; x++) {
        for (let y = x + 1; y < arms.length; y++) {
          const a = arms[x];
          const b = arms[y];
          if (!a || !b || gapOf(a, b) >= want) continue;
          const la = a.locked(dt);
          const lb = b.locked(dt);
          if (la && lb) continue;
          const d = a.activity(dt) - b.activity(dt);
          if (!la && !lb && Math.abs(d) < t.tie) {
            // A tie: both ease back together, as in the Blender pass.
            const ta = cur.get(a.arm) ?? 1;
            const tb = cur.get(b.arm) ?? 1;
            for (let k = 10; k >= 0; k--) {
              setScale(a, (ta * k) / 10);
              setScale(b, (tb * k) / 10);
              if (gapOf(a, b) >= want) break;
            }
            if (gapOf(a, b) < 0) unresolved.push({ arm: a.arm, dt });
            continue;
          }
          const order = la ? [b] : lb ? [a] : d > 0 ? [a, b] : [b, a];
          for (const yielder of order) {
            const other = yielder === a ? b : a;
            const top = cur.get(yielder.arm) ?? 1;
            let found = -1;
            for (let k = 10; k >= 0; k--) {
              const v = (top * k) / 10;
              setScale(yielder, v);
              if (handGap(caps.get(yielder.arm) ?? [], caps.get(other.arm) ?? []).gap >= want) {
                found = v;
                break;
              }
            }
            if (found >= 0) break;
            setScale(yielder, 0);
          }
          if (gapOf(a, b) < 0) {
            const calm = la ? b : lb ? a : d >= 0 ? a : b;
            unresolved.push({ arm: calm.arm, dt });
          }
        }
      }
      // Fingers can move a few centimetres between samples. Where a pair is close here, look halfway to
      // the next sample too, at the same scales, and ease the livelier arm further if it is needed there.
      if (i < last) {
        const close: Array<[PlanArm, PlanArm]> = [];
        for (let x = 0; x < arms.length; x++) {
          for (let y = x + 1; y < arms.length; y++) {
            const a = arms[x];
            const b = arms[y];
            if (a && b && gapOf(a, b) < want + 0.05) close.push([a, b]);
          }
        }
        if (close.length > 0) {
          const half = rel(i + 0.5);
          for (const a of arms) {
            a.at(half);
            caps.set(a.arm, a.pose(a.locked(half) ? 1 : (cur.get(a.arm) ?? 1)));
          }
          for (const [a, b] of close) {
            if (gapOf(a, b) >= want) continue;
            const la = a.locked(half);
            const lb = b.locked(half);
            if (la && lb) continue;
            const yielder = la ? b : lb ? a : a.activity(half) >= b.activity(half) ? a : b;
            const top = cur.get(yielder.arm) ?? 1;
            for (let k = 10; k >= 0; k--) {
              setScale(yielder, (top * k) / 10);
              if (gapOf(a, b) >= want) break;
            }
          }
        }
      }
      arms.forEach((a, k) => need[k]?.push(cur.get(a.arm) ?? 1));
    }

    // Min filter, then box average of the same width: never above what any nearby sample needed.
    const values: number[][] = Array.from({ length: ARM_COUNT }, () => []);
    arms.forEach((a, k) => {
      const r = need[k] ?? [];
      const at = (j: number): number => r[Math.max(0, Math.min(r.length - 1, j))] ?? 1;
      const mins = r.map((_, j) => {
        let m = Infinity;
        for (let q = j - w; q <= j + w; q++) m = Math.min(m, at(q));
        return m;
      });
      const mAt = (j: number): number => mins[Math.max(0, Math.min(mins.length - 1, j))] ?? 1;
      values[a.arm] = mins.map((_, j) => {
        let sum = 0;
        for (let q = j - w; q <= j + w; q++) sum += mAt(q);
        return sum / (2 * w + 1);
      });
    });

    // Walk the plan forward from the live scales. The gap is not always monotonic in the scale: an arm
    // can be clear when held and when free but touching in between, so smoothing (which assumes less
    // sway is safer) can ask for a scale the arm cannot reach without passing through contact. At each
    // sample, from the scale chosen at the sample before, an arm moves toward its smoothed target only
    // as far as the hands stay clear. It crosses a touching band only when that band is gone.
    const zero = -first; // index of dt = 0
    const order = [...arms].sort((x, y) => y.activity(0) - x.activity(0));
    const chosen = new Map<number, number>(
      arms.map((a, k) => [a.arm, a.locked(rel(0)) ? 1 : (live[k] ?? 1)]),
    );
    const grid = 20;
    for (let idx = zero; idx <= last - first; idx++) {
      yield;
      const dt = rel(idx + first);
      const caps = new Map<number, readonly Capsule[]>();
      for (const a of arms) {
        a.at(dt);
        caps.set(a.arm, a.pose(a.locked(dt) ? 1 : (chosen.get(a.arm) ?? 1)));
      }
      const nearestGap = (a: PlanArm): number => {
        let g = Infinity;
        for (const o of arms)
          if (o !== a) g = Math.min(g, handGap(caps.get(a.arm) ?? [], caps.get(o.arm) ?? []).gap);
        return g;
      };
      for (const a of order) {
        if (a.locked(dt)) continue;
        const top = Math.max(0, Math.min(1, a.cap(dt)));
        const prev = Math.min(top, chosen.get(a.arm) ?? 1);
        const goal = Math.min(top, values[a.arm]?.[idx] ?? 1);
        const clearAt = (v: number): boolean => {
          caps.set(a.arm, a.pose(v));
          return nearestGap(a) >= want;
        };
        let v = prev;
        // The arm is already posed at prev (start of this sample).
        if (nearestGap(a) >= want + 0.15) {
          // Far from every other hand: no need to walk the way to the target.
          caps.set(a.arm, a.pose(goal));
          chosen.set(a.arm, goal);
          const row = values[a.arm];
          if (row) row[idx] = goal;
          continue;
        }
        const roomy = (x: number): boolean => {
          caps.set(a.arm, a.pose(x));
          return nearestGap(a) >= want + 0.04;
        };
        if (Math.abs(goal - prev) > 1e-6 && roomy(prev) && roomy(goal)) {
          v = goal; // plenty of room at both ends: no need to walk the way between
        } else if (Math.abs(goal - prev) > 1e-6) {
          // Step from prev toward goal while every step stays clear.
          const dir = Math.sign(goal - prev);
          const stepSize = top / grid || 1 / grid;
          let x = prev;
          while (Math.abs(goal - x) > 1e-6) {
            const next = dir > 0 ? Math.min(goal, x + stepSize) : Math.max(goal, x - stepSize);
            if (!clearAt(next)) break;
            x = next;
          }
          v = x;
        }
        if (!clearAt(v)) {
          // Not clear where it is (the others moved in): the nearest clear scale, either way.
          let best = -1;
          for (let k = 0; k <= grid; k++) {
            const x = (top * k) / grid;
            if (clearAt(x) && (best < 0 || Math.abs(x - v) < Math.abs(best - v))) best = x;
          }
          if (best >= 0) v = best;
        }
        caps.set(a.arm, a.pose(v));
        chosen.set(a.arm, v);
        const row = values[a.arm];
        if (row) row[idx] = v;
      }
    }

    this.prevStart = this.planStart;
    this.prevValues = this.planValues;
    this.planStart = now + first * t.planStep;
    this.planValues = values;
    this.committedAt = clock();
    this.lastPlan = now;
    for (const [arm, pin] of this.pinned)
      if (pin.at <= this.planBegunAtCommit) this.pinned.delete(arm);
    return { unresolved };
  }

  /**
   * The planned sway scale for `arm` at time `now` (1 if there is no plan). A new plan does not change
   * the next keepAhead seconds (the previous plan still holds there), then crossfades in over blendIn,
   * so the arm follows one steady path instead of being pulled by each new plan.
   */
  planned(arm: number, now: number): number {
    const fresh = this.sample(this.planValues[arm] ?? [], this.planStart, now);
    const old = this.prevValues[arm] ?? [];
    if (old.length === 0) return fresh;
    const since = now - this.committedAt - this.timing.keepAhead;
    if (since >= this.timing.blendIn) return fresh;
    const prior = this.sample(old, this.prevStart, now);
    const u = Math.max(0, since / this.timing.blendIn);
    return Math.min(prior, fresh) + (fresh - Math.min(prior, fresh)) * u;
  }

  private sample(v: readonly number[], start: number, now: number): number {
    if (v.length === 0) return 1;
    const f = (now - start) / this.timing.planStep;
    const i = Math.max(0, Math.min(v.length - 1, Math.floor(f)));
    const j = Math.min(v.length - 1, i + 1);
    const u = Math.max(0, Math.min(1, f - i));
    return (v[i] ?? 1) + ((v[j] ?? 1) - (v[i] ?? 1)) * u;
  }

  /** Moves the live scale toward min(plan, cap) at the rate limits. Locked arms stay at 1. */
  follow(dt: number, now: number, arm: number, cap: number, locked: boolean): number {
    const cur = this.scale[arm] ?? 1;
    const pin = this.pinned.get(arm);
    if (pin && !locked) {
      this.scale[arm] = Math.min(pin.value, Math.max(0, Math.min(1, cap)));
      return this.scale[arm] ?? cur;
    }
    if (locked) {
      this.scale[arm] = cur; // untouched while locked; the caller sets it when the lock ends
      return 1;
    }
    // Successive plans differ a little; a short low-pass on the target keeps the arm from chasing each
    // one back up (no frame-to-frame back and forth). The cap (an action clearing the stage) is never delayed.
    // Easing off is only just smoothed (easeLag), so it stays safe; getting sway back is slower.
    const raw = this.planned(arm, now);
    const prevTarget = this.target[arm] ?? raw;
    const lag = raw <= prevTarget ? this.timing.easeLag : this.timing.targetLag;
    let smoothed = prevTarget + (raw - prevTarget) * Math.min(1, dt / lag);
    if (Math.abs(raw - smoothed) < 1e-3) smoothed = raw;
    this.target[arm] = smoothed;
    const want = Math.min(smoothed, Math.max(0, Math.min(1, cap)));
    const next =
      want < cur
        ? Math.max(want, cur - this.timing.rateDown * dt)
        : Math.min(want, cur + this.timing.rateUp * dt);
    this.scale[arm] = next;
    return next;
  }
}
