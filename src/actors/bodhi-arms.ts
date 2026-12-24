import * as THREE from 'three';
import {
  ARM_COUNT,
  IdleScheduler,
  YieldPlanner,
  YIELD_TIMING,
  activityScore,
  type Level,
  type PairGap,
  type PlanArm,
  neighboursOf,
} from './arm-idle';
import { REACTIONS, type BodhiArmRig } from './bodhi-arm-rig';
import { handGap, type Capsule } from './hand-capsules';
import { Shudder } from './shudder';
import { BELL_STUN, FACE_GUARD } from '../game/config';

/**
 * Bodhi's five arms together (M3.3): the idle schedule, the clips, the live hand check with yield,
 * and actions (the slam now; attacks as they are added). One update per frame, in this order:
 *
 * 1. The scheduler moves each arm between passive, mid and dynamic (RNG, rules doc section 3).
 * 2. Each rig plays its clips at those weights (and its action, if one is running).
 * 3. Every 0.1 s the yield planner looks 1.5 s ahead (the clips are deterministic and windows are
 *    decided ahead) and plans, smoothly, how much sway each arm keeps so no two hands come close. An
 *    acting arm never yields. If two hands would touch even with both arms fully held (the fingers
 *    alone), the livelier arm's window is cut, so it calms to passive before it gets there.
 * 4. Each arm's sway follows the plan at a limited rate. A live check guards the rare miss: if two
 *    hands would touch now, the livelier arm eases back at once and the plan is redone.
 *
 * Actions (the slam now; attacks as they are added):
 *
 * - prepare (0.4 s): the acting arm eases its sway to its rest-spread pose (the pose the action starts
 *   from). Its neighbours drop any dynamic window; every other arm keeps idling.
 * - act: the action plays over the rest-spread pose, locked. It counts as active, so its neighbours
 *   cannot go dynamic, but every arm keeps its idle. The planner knows the action's motion ahead of
 *   time and eases the others' sway only where their hands would come close.
 * - settle (1.2 s): the acting arm returns to its idle from the rest-spread pose.
 *
 * One action runs at a time, and beside it one arm may guard Bodhi's face (`guard`, the block).
 */
export interface ArmsFrame {
  /** Closest hand-to-hand gap per pair of arms, this frame. */
  gaps: PairGap[];
  /** Arms with part of their sway held back right now. */
  pressed: Set<number>;
  /** Arms whose action finished this frame, with the action's name. */
  actionsFinished: Array<{ arm: number; action: string }>;
  /** Arms calmed this frame because their hands could not be cleared by the yield. */
  calmed: number[];
  /** True if the live check had to step in this frame (a miss by the plan). */
  emergency: boolean;
}

export type StagePhase = 'prepare' | 'act' | 'settle';

export interface Stage {
  arm: number;
  action: string;
  phase: StagePhase;
  /** Seconds into the phase. */
  t: number;
}

/** The action that runs beside the others: a hand held in front of Bodhi's face. */
const GUARD_ACTION = 'block';

export const STAGE_TIMING = { prepare: 0.4, settle: 1.2 };

/**
 * Lean away: the live guard tilts the livelier arm of a close pair away from the other. Radians: up to
 * 15 degrees, at 50 degrees a second (half that while only approaching), relaxing at 8 degrees a second.
 * `start` is how far above the amber margin it begins.
 */
export const LEAN = {
  max: (15 * Math.PI) / 180,
  rate: (50 * Math.PI) / 180,
  relax: (8 * Math.PI) / 180,
  start: 0.01,
  /** Extra gap over the start before a lean relaxes: in between it holds, so it does not flutter. */
  hold: 0.02,
  /** Seconds for the lean's speed to follow a change: gentle, and quick inside the amber band. */
  ease: 0.12,
  easeUrgent: 0.03,
};

/** Most time the yield planner may take in one frame; a plan is spread over frames. */
export const PLAN_BUDGET_MS = 1.5;

function smooth01(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

export class BodhiArms {
  readonly scheduler: IdleScheduler;
  readonly planner = new YieldPlanner();
  yieldEnabled = true;
  /** Seconds since start, the clock the planner works in. */
  time = 0;
  /** Times the live guard had to step in (arms touching), since start. */
  emergencies = 0;
  private readonly v0 = new THREE.Vector3();
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly v3 = new THREE.Vector3();
  /** The actions in progress: at most one attack or reaction, and the guard (which may overlap). */
  private stages: Stage[] = [];
  /** Each arm's lean speed now, radians a second (the live guard's leanToward). */
  private readonly leanSpeed: number[] = Array.from({ length: ARM_COUNT }, () => 0);
  /** Set once the arms have been started clear of each other (openClear). */
  private opened = false;
  /** Most sway each arm may have this frame (eased to 0 to clear the stage for an action). */
  readonly cap: number[] = Array.from({ length: ARM_COUNT }, () => 1);

  constructor(
    readonly rigs: readonly BodhiArmRig[],
    seed = 7,
  ) {
    if (rigs.length !== ARM_COUNT || rigs.some((r, k) => r.arm !== k)) {
      throw new Error('BodhiArms needs the five rigs, indexed by arm');
    }
    this.scheduler = new IdleScheduler(seed);
    const rad = Math.PI / 180;
    this.shudders = rigs.map((rig) => {
      const { arm, hand } = rig.shudderBones;
      return new Shudder(
        [
          ...arm.map((bone) => ({ bone, angle: BELL_STUN.armDeg * rad })),
          ...hand.map((bone) => ({ bone, angle: BELL_STUN.fingerDeg * rad })),
        ],
        rig.arm * 1.3,
      );
    });
  }

  /** The bell's shudder, laid over the arms' pose: how hard (0 to 1) and its clock. */
  readonly shudder = { amount: 0, seconds: 0 };
  private readonly shudders: Shudder[];
  /** How hard each arm still shakes from an arrow it stopped, 1 at the strike. */
  private readonly flinches: number[] = Array.from({ length: ARM_COUNT }, () => 0);
  private lastFrame: ArmsFrame = {
    gaps: [],
    pressed: new Set(),
    actionsFinished: [],
    calmed: [],
    emergency: false,
  };

  /**
   * One frame. With no time passing (`dt` 0: stunned) the arms hold their pose exactly and only
   * shudder; the pose is not worked out again, as blending a held pose with itself would drift.
   * Then only a hand guarding the face moves, by `limp` seconds: it drops away.
   */
  update(dt: number, limp = 0): ArmsFrame {
    let moved = false;
    for (const s of this.shudders) moved = s.undo() || moved;
    if (dt > 0) this.lastFrame = this.advance(dt);
    else if (limp > 0) this.dropGuard(limp);
    const { amount, seconds } = this.shudder;
    this.shudders.forEach((s, arm) => {
      const flinch = this.flinches[arm] ?? 0;
      this.flinches[arm] =
        flinch < 0.01 ? 0 : flinch * Math.exp(-(dt || limp) / FACE_GUARD.flinchSeconds);
      const shake = Math.max(amount, flinch);
      if (shake <= 0) return;
      s.apply(shake, amount > 0 ? seconds : this.time);
      moved = true;
    });
    if (moved) for (const rig of this.rigs) rig.root.updateMatrixWorld(true);
    return dt > 0
      ? this.lastFrame
      : { ...this.lastFrame, actionsFinished: [], calmed: [], emergency: false };
  }

  /**
   * Holds `arm`'s hand in front of Bodhi's face (it rises if it is free), or lowers it with null.
   * Call every frame while it should stay up.
   */
  guard(arm: number | null): void {
    for (const rig of this.rigs) if (rig.arm !== arm) rig.setHold(GUARD_ACTION, false);
    if (arm === null) return;
    if (this.guarding === arm || this.play(arm, GUARD_ACTION))
      this.rigs[arm]?.setHold(GUARD_ACTION, true);
  }

  /** The arm whose hand is at Bodhi's face, or on its way there or back; or null. */
  get guarding(): number | null {
    return this.stages.find((s) => s.action === GUARD_ACTION && s.phase === 'act')?.arm ?? null;
  }

  /** Shakes an arm: it stopped an arrow. */
  flinch(arm: number): void {
    this.flinches[arm] = 1;
  }

  /** Whether an arm is in no action, nor settling from one. */
  atRest(arm: number): boolean {
    return !this.stageOf(arm);
  }

  /** The action an arm is in (preparing, acting or settling), or undefined. */
  stageOf(arm: number): Readonly<Stage> | undefined {
    return this.stages.find((s) => s.arm === arm);
  }

  /** Moves only the guarding arm, up to the end of its action (the rest is done once time runs). */
  private dropGuard(dt: number): void {
    const st = this.stages.find((s) => s.action === GUARD_ACTION && s.phase === 'act');
    const rig = st && this.rigs[st.arm];
    if (!st || !rig) return;
    const step = Math.min(dt, rig.actionRemaining - 1e-3);
    if (step <= 0) return;
    st.t += step;
    rig.update(step);
    rig.pose(1);
  }

  reseed(seed: number): void {
    this.scheduler.reseed(seed);
    this.planner.reset();
  }

  /** The sway scale each arm is using (1 full sway, 0 rest-spread pose). */
  get scale(): readonly number[] {
    return this.planner.scale;
  }

  /** Drops any action and starts every arm idling afresh, clear of the others (a new game). */
  reset(): void {
    for (const s of this.shudders) s.undo();
    this.stages = [];
    this.flinches.fill(0);
    this.cap.fill(1);
    this.leanSpeed.fill(0);
    for (const rig of this.rigs) {
      rig.solo(null);
      rig.holdBlend = 0;
      rig.leanAngle = 0;
      this.scheduler.setHeld(rig.arm, false);
    }
    this.planner.reset();
    this.opened = false;
  }

  /** Forces a level on one arm for debugging (null returns it to the schedule). */
  force(arm: number, level: Level | null): void {
    this.scheduler.force(arm, level);
  }

  /** The attack or reaction in progress (preparing, acting or settling), or null. Not the guard. */
  get stage(): Readonly<Stage> | null {
    return this.stages.find((s) => s.action !== GUARD_ACTION) ?? null;
  }

  /** The arm with an action in progress (any phase), or null. */
  get actingArm(): number | null {
    return this.stage?.arm ?? null;
  }

  /** Every action any arm has (the slam, and attacks as they are added). */
  get actionNames(): string[] {
    return [...new Set(this.rigs.flatMap((r) => r.actionNames))].sort();
  }

  /**
   * Starts an action on `arm` (after a short prepare). Refused (false) while another action is in
   * progress (the guard and the rest do not count for each other), while the arm is busy itself or
   * plays a solo clip, or if the arm has no such action.
   */
  play(arm: number, action: string): boolean {
    const rig = this.rigs[arm];
    const taken = action === GUARD_ACTION ? this.guarding !== null : this.stage !== null;
    if (!rig || taken || this.stageOf(arm)) return false;
    if (rig.soloName || !rig.actionNames.includes(action)) return false;
    const stage: Stage = { arm, action, phase: 'prepare', t: 0 };
    // A reaction (being hit) skips the prepare: it starts now, from wherever the arm is.
    if (REACTIONS.has(action)) {
      if (!rig.startAction(action)) return false;
      stage.phase = 'act';
    }
    this.stages.push(stage);
    // The acting arm leaves the idle (and counts as active); its neighbours drop any dynamic window
    // but keep idling. The other arms carry on with their schedule.
    this.scheduler.setHeld(arm, true);
    for (const n of neighboursOf(arm)) this.scheduler.cutActive(n);
    this.planner.invalidate();
    return true;
  }

  /** Starts the ground slam on `arm`. */
  slam(arm: number): boolean {
    return this.play(arm, 'slam');
  }

  private advanceStages(dt: number): void {
    this.cap.fill(1);
    for (const st of [...this.stages]) this.advanceStage(st, dt);
  }

  private advanceStage(st: Stage, dt: number): void {
    st.t += dt;
    if (st.phase === 'prepare' && st.t >= STAGE_TIMING.prepare) {
      if (this.rigs[st.arm]?.startAction(st.action)) {
        st.phase = 'act';
        st.t = 0;
        this.planner.invalidate(); // the action's motion is known now: plan around it
      } else {
        this.endStage(st);
        return;
      }
    } else if (st.phase === 'settle' && st.t >= STAGE_TIMING.settle) {
      this.endStage(st);
      return;
    }
    this.cap[st.arm] = this.capAt(st.arm, 0);
  }

  /** How much rest-spread pose the acting arm blends under its idle (fingers included), 0 to 1. */
  private holdBlendOf(arm: number): number {
    const st = this.stageOf(arm);
    if (!st) return 0;
    if (st.phase === 'prepare') return smooth01(st.t / STAGE_TIMING.prepare);
    if (st.phase === 'act') {
      const fade = REACTIONS.get(st.action);
      return fade === undefined ? 1 : smooth01(st.t / fade);
    }
    return 1 - smooth01(st.t / STAGE_TIMING.settle);
  }

  private endStage(st: Stage): void {
    if (st.phase !== 'settle') this.scheduler.setHeld(st.arm, false);
    this.stages.splice(this.stages.indexOf(st), 1);
    this.cap[st.arm] = 1;
  }

  /**
   * Most sway arm `arm` may have `dt` seconds from now. Only an acting arm is limited: it eases to its
   * rest-spread pose while preparing, acts from there, and eases back while settling. The others idle.
   */
  private capAt(arm: number, dt: number): number {
    const st = this.stageOf(arm);
    if (!st) return 1;
    const prep = STAGE_TIMING.prepare;
    const settle = STAGE_TIMING.settle;
    if (st.phase === 'prepare') {
      const t = st.t + dt;
      if (t < prep) return 1 - smooth01(t / prep);
      const remaining = (this.rigs[st.arm]?.actionDuration(st.action) ?? 0) + prep - t;
      return remaining > 0 ? 0 : smooth01(-remaining / settle);
    }
    if (st.phase === 'act') {
      const remaining = (this.rigs[st.arm]?.actionRemaining ?? 0) - dt;
      if (remaining <= 0) return smooth01(-remaining / settle);
      // A reaction hands over from the idle as quickly as its clip blends in.
      const fade = REACTIONS.get(st.action);
      return fade === undefined ? 0 : 1 - smooth01((st.t + dt) / fade);
    }
    return smooth01((st.t + dt) / settle);
  }

  private lockedAt(arm: number, dt: number): boolean {
    const rig = this.rigs[arm];
    if (!rig || !this.yieldEnabled) return true;
    if (rig.soloName) return true;
    return rig.acting && dt < rig.actionRemaining;
  }

  private planArms(): PlanArm[] {
    return this.rigs.map((rig) => ({
      arm: rig.arm,
      at: (dt: number) =>
        rig.evalAt(dt, this.scheduler.weightsAt(rig.arm, this.scheduler.time + dt)),
      pose: (s: number) => rig.pose(s),
      locked: (dt: number) => this.lockedAt(rig.arm, dt),
      activity: (dt: number) =>
        activityScore(
          this.scheduler.weightsAt(rig.arm, this.scheduler.time + dt),
          this.lockedAt(rig.arm, dt),
        ),
      cap: (dt: number) => this.capAt(rig.arm, dt),
    }));
  }

  /** Moves an arm's lean at a speed that eases toward `speed` (radians a second) over `ease` seconds. */
  private leanToward(rig: BodhiArmRig, speed: number, ease: number, dt: number): void {
    const v = this.leanSpeed[rig.arm] ?? 0;
    const next = v + (speed - v) * (1 - Math.exp(-dt / ease));
    const angle = rig.leanAngle + next * dt;
    rig.leanAngle = Math.max(0, Math.min(LEAN.max, angle));
    this.leanSpeed[rig.arm] = angle <= 0 || angle >= LEAN.max ? 0 : next;
  }

  /**
   * Before the first frame is seen: makes a whole plan at once, from the rest-spread pose (where every
   * arm is clear), and starts each arm on it. Otherwise the scene opens with the idle clips' own
   * overlaps, and the live guard shoves the arms apart while the first plan is still being made.
   */
  private openClear(): void {
    this.opened = true;
    if (!this.yieldEnabled) return;
    this.planner.scale.fill(0);
    for (const rig of this.rigs) rig.pose(0);
    this.planner.begin(this.time, this.planArms(), () => this.time);
    this.planner.work(Infinity, () => this.rigs.forEach((r) => r.restore()));
    for (const rig of this.rigs)
      this.planner.scale[rig.arm] = this.planner.planned(rig.arm, this.time);
  }

  /** Debug timing: milliseconds spent in each part of `advance`, summed until read and cleared. */
  readonly profile = { rigs: 0, plan: 0, follow: 0, guard: 0 };

  private advance(dt: number): ArmsFrame {
    let t0 = performance.now();
    const lap = (key: keyof BodhiArms['profile']): void => {
      const now = performance.now();
      this.profile[key] += now - t0;
      t0 = now;
    };
    for (const rig of this.rigs) rig.refreshMeasure();
    this.time += dt;
    this.advanceStages(dt);
    this.scheduler.update(dt);
    const actionsFinished: ArmsFrame['actionsFinished'] = [];
    const acting = this.stages.some((s) => s.phase === 'act');
    for (const rig of this.rigs) {
      rig.duringAction = acting;
      rig.holdBlend = this.holdBlendOf(rig.arm);
      rig.setIdleWeights(this.scheduler.weights(rig.arm));
      const done = rig.update(dt);
      if (!done) continue;
      actionsFinished.push({ arm: rig.arm, action: done });
      const st = this.stages.find((s) => s.arm === rig.arm);
      if (st) {
        // Back to idle from the rest-spread pose: the arm starts fully held and eases out.
        st.phase = 'settle';
        st.t = 0;
        this.planner.scale[rig.arm] = 0;
        this.cap[rig.arm] = 0;
        this.scheduler.setHeld(rig.arm, false);
        this.planner.invalidate();
      }
    }

    if (!this.opened) this.openClear();
    lap('rigs');
    // Plan ahead (every planStep), then put every rig back at the present.
    const calmed: number[] = [];
    if (this.yieldEnabled && !this.planner.busy && this.planner.due(this.time)) {
      this.planner.begin(this.time, this.planArms(), () => this.time);
    }
    const result = this.yieldEnabled
      ? this.planner.work(PLAN_BUDGET_MS, () => this.rigs.forEach((r) => r.restore()))
      : null;
    if (result) {
      for (const u of result.unresolved) {
        const rig = this.rigs[u.arm];
        if (
          !rig ||
          rig.acting ||
          this.stages.length > 0 ||
          this.scheduler.view(u.arm).forced !== null
        )
          continue;
        if (!calmed.includes(u.arm) && this.scheduler.isActive(u.arm)) {
          this.scheduler.cut(u.arm);
          calmed.push(u.arm);
        }
      }
      if (calmed.length > 0) this.planner.invalidate();
    }

    lap('plan');
    // Follow the plan. Every arm first takes its pose at last frame's scale; then each step toward the
    // plan is kept only if it does not bring its hand closer to a neighbour that is already near. (The
    // gap is not always monotonic in the scale: an arm can be clear when held and when free, but not in
    // between. It then waits where it is clear until the arms move apart, instead of stepping into the
    // touching band and being pushed back every frame.)
    const caps: Array<readonly Capsule[]> = [];
    const pressed = new Set<number>();
    const scaleNow = (arm: number): number =>
      this.lockedAt(arm, 0) || !this.yieldEnabled ? 1 : (this.planner.scale[arm] ?? 1);
    for (const rig of this.rigs) caps[rig.arm] = rig.pose(scaleNow(rig.arm));
    const nearest = (arm: number): number => {
      let g = Infinity;
      for (let k = 0; k < ARM_COUNT; k++)
        if (k !== arm) g = Math.min(g, handGap(caps[arm] ?? [], caps[k] ?? []).gap);
      return g;
    };
    const watch = YIELD_TIMING.margin + YIELD_TIMING.buffer;
    for (const rig of this.rigs) {
      const locked = this.lockedAt(rig.arm, 0);
      if (!this.yieldEnabled || locked) continue;
      const before = this.planner.scale[rig.arm] ?? 1;
      const gapBefore = nearest(rig.arm);
      const s = this.planner.follow(dt, this.time, rig.arm, this.cap[rig.arm] ?? 1, false);
      caps[rig.arm] = rig.pose(s);
      const gapAfter = nearest(rig.arm);
      const capNow = this.cap[rig.arm] ?? 1;
      if (gapAfter < watch && gapAfter < gapBefore && s <= capNow) {
        this.planner.scale[rig.arm] = Math.min(before, capNow);
        caps[rig.arm] = rig.pose(this.planner.scale[rig.arm] ?? before);
      }
    }
    for (const rig of this.rigs)
      if (!this.lockedAt(rig.arm, 0) && (this.planner.scale[rig.arm] ?? 1) < 0.999)
        pressed.add(rig.arm);

    lap('follow');
    // Live guard between plan samples: lean away. When two arms are inside the amber band, the livelier
    // (unlocked) arm tilts its whole arm away from the other about its sway root. Unlike easing the sway
    // back, tilting away always opens the gap, so it can be smooth and quick. Leans relax once there is
    // room again. Only if the arms still touch does the guard also take the nearest clear sway.
    let emergency = false;
    const gaps: PairGap[] = [];
    const leaned = new Set<number>();
    for (let a = 0; a < ARM_COUNT; a++) {
      for (let b = a + 1; b < ARM_COUNT; b++) {
        let gap = handGap(caps[a] ?? [], caps[b] ?? []).gap;
        if (this.yieldEnabled && gap < YIELD_TIMING.margin + LEAN.start) {
          const la = this.lockedAt(a, 0);
          const lb = this.lockedAt(b, 0);
          const wa = activityScore(this.scheduler.weights(a), la);
          const wb = activityScore(this.scheduler.weights(b), lb);
          const y = la ? b : lb ? a : wa >= wb ? a : b;
          const o = y === a ? b : a;
          const rig = this.rigs[y];
          const other = this.rigs[o];
          if (rig && other && !(la && lb)) {
            // Axis: turn the arm's root-to-palm line away from the other palm.
            rig.toMeasure(rig.swayRootPosition(this.v0));
            if (rig.hand[0]) {
              rig.hand[0].bone.getWorldPosition(this.v1);
              rig.toMeasure(this.v1);
            }
            if (other.hand[0]) {
              other.hand[0].bone.getWorldPosition(this.v2);
              rig.toMeasure(this.v2);
            }
            const away = this.v3.subVectors(this.v1, this.v2).normalize();
            const reach = this.v1.sub(this.v0).normalize();
            const axis = this.v2.crossVectors(reach, away);
            if (axis.lengthSq() > 1e-8) {
              axis.normalize();
              if (rig.leanAngle === 0) rig.leanAxis.copy(axis);
              else rig.leanAxis.lerp(axis, 0.2).normalize();
              const urgency = gap < YIELD_TIMING.margin ? 1 : 0.5;
              this.leanToward(
                rig,
                LEAN.rate * urgency,
                urgency === 1 ? LEAN.easeUrgent : LEAN.ease,
                dt,
              );
              leaned.add(y);
              caps[y] = rig.pose(this.planner.scale[y] ?? 1);
              gap = handGap(caps[a] ?? [], caps[b] ?? []).gap;
            }
          }
          if (gap < 0 && this.yieldEnabled) {
            const order = la ? [b] : lb ? [a] : wa >= wb ? [a, b] : [b, a];
            for (const z of order) {
              const r = this.rigs[z];
              if (!r) continue;
              const cur = this.planner.scale[z] ?? 1;
              const top = Math.max(0, Math.min(1, this.cap[z] ?? 1));
              let best = -1;
              for (let k = 0; k <= 20; k++) {
                const v = (top * k) / 20;
                caps[z] = r.pose(v);
                if (
                  handGap(caps[a] ?? [], caps[b] ?? []).gap >= 0.002 &&
                  (best < 0 || Math.abs(v - cur) < Math.abs(best - cur))
                )
                  best = v;
              }
              const v = best >= 0 ? best : cur;
              caps[z] = r.pose(v);
              this.planner.scale[z] = v;
              this.planner.pin(z, v, this.time);
              gap = handGap(caps[a] ?? [], caps[b] ?? []).gap;
              emergency = true;
              if (gap >= 0) break;
            }
          }
        }
        gaps.push({ a, b, gap });
      }
    }
    // Leans relax when there is clearly room again, and hold still until then.
    for (const rig of this.rigs) {
      if (leaned.has(rig.arm) || rig.leanAngle === 0) continue;
      let room = Infinity;
      for (const g of gaps) if (g.a === rig.arm || g.b === rig.arm) room = Math.min(room, g.gap);
      const roomy = room > YIELD_TIMING.margin + LEAN.start + LEAN.hold;
      this.leanToward(rig, roomy ? -LEAN.relax : 0, LEAN.ease, dt);
      caps[rig.arm] = rig.pose(this.planner.scale[rig.arm] ?? 1);
    }
    if (emergency) {
      this.emergencies++;
      this.planner.invalidate();
    }
    lap('guard');
    return { gaps, pressed, actionsFinished, calmed, emergency };
  }
}
