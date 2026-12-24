import { describe, expect, it } from 'vitest';
import {
  ARM_COUNT,
  ARM_ORDER,
  IDLE_TIMING,
  IdleScheduler,
  YieldPlanner,
  activityScore,
  YIELD_TIMING,
  mulberry32,
  neighboursOf,
  type PlanArm,
} from '../src/actors/arm-idle';

const DT = 1 / 30;

/** Runs a scheduler for `seconds`, calling `check` every step. */
function run(s: IdleScheduler, seconds: number, check: (s: IdleScheduler) => void): void {
  for (let t = 0; t < seconds; t += DT) {
    s.update(DT);
    check(s);
  }
}

function weightOf(s: IdleScheduler, arm: number): number {
  const w = s.weights(arm);
  return w.mid + w.dynamic;
}

describe('arm layout', () => {
  it('has neighbours only next to each other in the row 4, 1, 2, 3, 0', () => {
    expect(neighboursOf(4)).toEqual([1]);
    expect(neighboursOf(1)).toEqual([4, 2]);
    expect(neighboursOf(2)).toEqual([1, 3]);
    expect(neighboursOf(3)).toEqual([2, 0]);
    expect(neighboursOf(0)).toEqual([3]);
    expect(() => neighboursOf(7)).toThrow();
  });

  it('seeded RNG repeats and stays in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

describe('idle scheduler', () => {
  const dyn = (s: IdleScheduler, arm: number): number => s.weights(arm).dynamic;

  it('never has two neighbouring arms dynamic, nor more than three, over two hours', () => {
    const problems: string[] = [];
    let mostActive = 0;
    for (const seed of [1, 7, 99, 12345]) {
      const s = new IdleScheduler(seed);
      run(s, 1800, (sch) => {
        const active = ARM_ORDER.filter((a) => dyn(sch, a) > 0);
        mostActive = Math.max(mostActive, active.length);
        if (active.length > IDLE_TIMING.maxActive)
          problems.push(`seed ${seed} t ${sch.time}: ${active.length} active`);
        for (const a of active) {
          for (const n of neighboursOf(a)) {
            if (dyn(sch, n) > 0)
              problems.push(`seed ${seed} t ${sch.time.toFixed(2)}: ${a} and ${n}`);
          }
        }
      });
    }
    expect(problems.slice(0, 5)).toEqual([]);
    expect(mostActive).toBeGreaterThanOrEqual(2);
  });

  it('lets mid run next to dynamic, unless mid is set to count as active', () => {
    let midBesideDynamic = 0;
    const s = new IdleScheduler(5);
    run(s, 1800, (sch) => {
      for (const a of ARM_ORDER) {
        if (dyn(sch, a) > 0 && neighboursOf(a).some((n) => sch.weights(n).mid > 0))
          midBesideDynamic++;
      }
    });
    expect(midBesideDynamic).toBeGreaterThan(0);

    const strict = new IdleScheduler(5, { ...IDLE_TIMING, midIsActive: true });
    let clashes = 0;
    run(strict, 1800, (sch) => {
      for (const a of ARM_ORDER) {
        const w = weightOf(sch, a);
        if (w > 0 && neighboursOf(a).some((n) => weightOf(sch, n) > 0)) clashes++;
      }
    });
    expect(clashes).toBe(0);
  });

  it('uses every arm and both active levels, with window lengths in range', () => {
    const s = new IdleScheduler(3);
    const levels = new Set<string>();
    const used = new Set<number>();
    let longestMid = 0;
    let longestDynamic = 0;
    run(s, 3600, (sch) => {
      for (let k = 0; k < ARM_COUNT; k++) {
        const v = sch.view(k);
        if (v.level === 'passive') continue;
        levels.add(v.level);
        used.add(k);
        if (v.level === 'mid') longestMid = Math.max(longestMid, v.remaining);
        else longestDynamic = Math.max(longestDynamic, v.remaining);
      }
    });
    expect(used.size).toBe(ARM_COUNT);
    expect(levels).toEqual(new Set(['mid', 'dynamic']));
    // Time left in a window can never exceed the longest window of its level.
    expect(longestMid).toBeLessThanOrEqual(IDLE_TIMING.mid[1] + 1e-9);
    expect(longestDynamic).toBeLessThanOrEqual(IDLE_TIMING.dynamic[1] + 1e-9);
  });

  it('starts and ends every window on passive (weight 0 at the edges, no jumps)', () => {
    const s = new IdleScheduler(11);
    const last = Array.from({ length: ARM_COUNT }, () => 0);
    let jump = 0;
    run(s, 1200, (sch) => {
      for (let k = 0; k < ARM_COUNT; k++) {
        const w = weightOf(sch, k);
        jump = Math.max(jump, Math.abs(w - (last[k] ?? 0)));
        last[k] = w;
      }
    });
    expect(jump).toBeLessThan(0.05);
  });

  it('is deterministic for a seed and differs between seeds', () => {
    const trace = (seed: number): string => {
      const s = new IdleScheduler(seed);
      const out: string[] = [];
      run(s, 300, (sch) => out.push(ARM_ORDER.map((a) => sch.view(a).level[0]).join('')));
      return out.join('|');
    };
    expect(trace(5)).toBe(trace(5));
    expect(trace(5)).not.toBe(trace(6));
  });

  it('holds an acting arm out of the idle and keeps its neighbours out of dynamic', () => {
    const s = new IdleScheduler(21);
    run(s, 60, () => {});
    s.setHeld(2, true);
    for (const n of neighboursOf(2)) s.cutActive(n);
    // The cut fades out; after that, arms 1 and 3 never go dynamic while 2 is held, but keep idling.
    run(s, IDLE_TIMING.cutFade + 0.05, () => {});
    let leaked = 0;
    let neighbourMid = 0;
    run(s, 300, (sch) => {
      if (!sch.isActive(2) || weightOf(sch, 2) > 0 || dyn(sch, 1) > 0 || dyn(sch, 3) > 0) leaked++;
      if (sch.weights(1).mid + sch.weights(3).mid > 0) neighbourMid++;
    });
    expect(leaked).toBe(0);
    expect(neighbourMid).toBeGreaterThan(0);
    s.setHeld(2, false);
    expect(s.isActive(2)).toBe(false);
  });

  it('cuts a window short with a quick fade to passive', () => {
    const s = new IdleScheduler(4);
    let cutArm = -1;
    for (let t = 0; t < 120 && cutArm < 0; t += DT) {
      s.update(DT);
      cutArm = ARM_ORDER.find((a) => weightOf(s, a) > 0.5) ?? -1;
    }
    expect(cutArm).toBeGreaterThanOrEqual(0);
    const before = weightOf(s, cutArm);
    s.cut(cutArm);
    s.update(DT);
    expect(weightOf(s, cutArm)).toBeLessThanOrEqual(before);
    run(s, IDLE_TIMING.cutFade, () => {});
    expect(weightOf(s, cutArm)).toBe(0);
  });

  it('forces a level on request and returns to the schedule afterwards', () => {
    const s = new IdleScheduler(8);
    s.force(4, 'dynamic');
    run(s, 2, () => {});
    expect(s.weights(4).dynamic).toBeCloseTo(1, 5);
    expect(s.view(4).level).toBe('dynamic');
    s.force(4, null);
    run(s, 2, () => {});
    expect(s.view(4).forced).toBeNull();
  });
});

describe('yield planner', () => {
  /** A one-capsule hand at x = base(t) + reach * scale, as a planner arm. */
  function fake(
    arm: number,
    base: (t: number) => number,
    reach: number,
    activity: number,
    locked = false,
  ) {
    let now = 0;
    let t = 0;
    const a: PlanArm & { setNow(n: number): void } = {
      arm,
      setNow(n: number) {
        now = n;
      },
      at(dt: number) {
        t = now + dt;
      },
      pose(scale: number) {
        const x = base(t) + reach * scale;
        return [{ a: { x, y: 0, z: 0 }, b: { x, y: 1, z: 0 }, radius: 0.05 }];
      },
      locked: () => locked,
      activity: () => activity,
      cap: () => 1,
    };
    return a;
  }

  /** Runs planner + follow for `seconds`; returns the live gap and scales per frame. */
  function simulate(
    arms: Array<ReturnType<typeof fake>>,
    seconds: number,
    planner = new YieldPlanner(),
  ) {
    const rows: Array<{ t: number; gap: number; s: number[] }> = [];
    let now = 0;
    for (let i = 0; i < seconds / DT; i++) {
      now += DT;
      for (const a of arms) a.setNow(now);
      if (planner.due(now)) planner.plan(now, arms);
      const s = arms.map((a) => planner.follow(DT, now, a.arm, a.cap(0), a.locked(0)));
      const caps = arms.map((a, k) => {
        a.at(0);
        return a.pose(s[k] ?? 1);
      });
      const [c0, c1] = caps;
      const g = c0 && c1 ? Math.abs((c0[0]?.a.x ?? 0) - (c1[0]?.a.x ?? 0)) - 0.1 : NaN;
      rows.push({ t: now, gap: g, s });
    }
    return { rows, planner };
  }

  it('leaves both arms at full sway while their hands stay clear', () => {
    const { rows } = simulate([fake(0, () => 0, 0.1, 2), fake(1, () => 1, 0, 0)], 3);
    expect(rows.every((r) => r.s.every((x) => x === 1))).toBe(true);
  });

  it('eases off ahead of time, smoothly, and keeps the hands apart', () => {
    // Arm 0's hand sweeps toward arm 1 and back once (a sway). At full sway it would overlap by 5 cm.
    const sweep = (t: number): number =>
      0.15 * Math.sin(Math.PI * Math.min(1, Math.max(0, (t - 2) / 2)));
    const { rows } = simulate([fake(0, sweep, 0.25, 2), fake(1, () => 0.45, 0, 0)], 6);
    const minGap = Math.min(...rows.map((r) => r.gap));
    expect(minGap).toBeGreaterThanOrEqual(YIELD_TIMING.margin);
    // It starts easing off before the hands are close.
    const firstEase = rows.find((r) => (r.s[0] ?? 1) < 0.999);
    const atFirstEase = firstEase?.gap ?? 0;
    expect(atFirstEase).toBeGreaterThan(YIELD_TIMING.margin + YIELD_TIMING.buffer);
    // No frame changes the scale faster than the rate limit (no snaps).
    let jump = 0;
    for (let i = 1; i < rows.length; i++)
      jump = Math.max(jump, Math.abs((rows[i]?.s[0] ?? 1) - (rows[i - 1]?.s[0] ?? 1)));
    expect(jump).toBeLessThanOrEqual(YIELD_TIMING.rateDown * DT + 1e-9);
    // And it gets its sway back afterwards.
    expect(rows.at(-1)?.s[0]).toBe(1);
    expect(rows.every((r) => r.s[1] === 1)).toBe(true);
  });

  it('never moves a locked arm (an action): the other arm makes room', () => {
    const { rows } = simulate([fake(0, () => 0, 0.25, 3, true), fake(1, () => 0.45, -0.2, 0)], 3);
    expect(rows.every((r) => r.s[0] === 1)).toBe(true);
    expect(rows.at(-1)?.s[1]).toBeLessThan(1);
    expect(Math.min(...rows.slice(30).map((r) => r.gap))).toBeGreaterThanOrEqual(
      YIELD_TIMING.margin,
    );
  });

  it('makes both arms yield on a tie', () => {
    const { rows } = simulate([fake(0, () => 0, 0.25, 1), fake(1, () => 0.4, -0.25, 1)], 3);
    expect(rows.at(-1)?.s[0]).toBeLessThan(1);
    expect(rows.at(-1)?.s[1]).toBeLessThan(1);
  });

  it('keeps sway that is clear rather than easing back into the neighbour', () => {
    // This hand swings away from its neighbour: easing back would bring it closer.
    const { rows } = simulate([fake(0, () => 0.3, -0.2, 2), fake(1, () => 0.42, 0, 0)], 3);
    expect(rows.every((r) => r.s[0] === 1)).toBe(true);
  });

  it('reports pairs that would touch even fully held, naming the livelier arm', () => {
    const planner = new YieldPlanner();
    const arms = [fake(0, () => 0, 0.1, 2), fake(1, () => 0.05, 0, 1)];
    for (const a of arms) a.setNow(1);
    const result = planner.plan(1, arms);
    expect(result.unresolved[0]?.arm).toBe(0);
  });

  it('scores slams above every idle level', () => {
    expect(activityScore({ mid: 0, dynamic: 1 }, true)).toBeGreaterThan(
      activityScore({ mid: 0, dynamic: 1 }, false),
    );
    expect(activityScore({ mid: 1, dynamic: 0 }, false)).toBeLessThan(
      activityScore({ mid: 0, dynamic: 1 }, false),
    );
  });
});
