import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src/actors/arm-idle';
import { BODHI_COMBAT, ENCOUNTER, PAWN_MARCH } from '../src/game/config';
import {
  AttackPlanner,
  EyeDirector,
  pawnOffsets,
  pressureAfter,
  type Move,
  type Situation,
} from '../src/game/director';

const ARMS = [0, 1, 2, 3, 4];
const still = (): boolean => true;

/** A director over hands that take `handHp` hits, with helpers to play it. */
function setup(seed = 1) {
  const hp = ARMS.map(() => BODHI_COMBAT.handHp as number);
  const director = new EyeDirector(ARMS, (arm) => (hp[arm] ?? 0) > 0, mulberry32(seed));
  director.begin();
  return {
    director,
    hp,
    /** Destroys the pawns for the next eye and returns the hand that opens. */
    next(): number {
      for (let i = 0; i < ENCOUNTER.pawnsPerEye; i++) {
        director.update(0.1, still);
        expect(director.open).toBeNull();
        director.pawnDestroyed();
      }
      director.update(0.1, still);
      expect(typeof director.open).toBe('number');
      return director.open as number;
    },
    shoot(): void {
      const arm = director.open as number;
      hp[arm] = (hp[arm] ?? 0) - 1;
      director.hit(arm, hp[arm] === 0);
    },
  };
}

describe('eye director', () => {
  it('goes 3 pawns, hand A, 3 pawns, hand B, and back, until A is destroyed', () => {
    const { director, hp, next, shoot } = setup();
    const order: number[] = [];
    for (let i = 0; i < 5; i++) {
      order.push(next());
      shoot();
    }
    const [a, b] = order as [number, number];
    expect(a).not.toBe(b);
    expect(order).toEqual([a, b, a, b, a]);
    expect([hp[a], hp[b]]).toEqual([0, 1]);
    expect(director.open).toBe('face');
  });

  it('starts on any hand', () => {
    const first = new Set(Array.from({ length: 60 }, (_, seed) => setup(seed).next()));
    expect(first.size).toBe(ARMS.length);
  });

  it('shuts an eye that is not hit, and opens the same one after 3 more pawns', () => {
    const { director, next, shoot } = setup();
    next();
    shoot();
    const b = next();
    director.update(ENCOUNTER.eyeSeconds - 0.2, still);
    expect(director.open).toBe(b);
    director.update(0.3, still);
    expect(director.open).toBeNull();
    director.update(60, still);
    expect(director.open).toBeNull(); // time alone does not reopen it
    expect(next()).toBe(b);
  });

  it('moves on to the other hand and a new partner once one is destroyed', () => {
    const { director, next, shoot } = setup();
    let a = 0;
    let b = 0;
    for (let i = 0; i < 5; i++) {
      const arm = next();
      if (i === 0) a = arm;
      if (i === 1) b = arm;
      shoot();
    }
    director.hit('face', false);
    expect(director.open).toBeNull();
    expect(director.stage).toBe(2);
    expect(next()).toBe(b);
    shoot(); // its last hit
    expect(director.open).toBe('face');
    director.update(ENCOUNTER.faceSeconds + 0.1, still);
    expect(director.open).toBeNull();
    expect(director.stage).toBe(2); // a missed face does not count
    expect([a, b]).not.toContain(next());
  });

  it('exposes the face to one hit while stunned, beside the open eye', () => {
    const { director, next } = setup();
    expect(director.exposed).toEqual([]);
    director.stun();
    expect(director.exposed).toEqual(['face']);
    director.wake();
    expect(director.exposed).toEqual([]);
    const arm = next();
    director.stun();
    expect(director.exposed).toEqual([arm, 'face']);
    director.hit('face', false);
    expect(director.exposed).toEqual([arm]); // the hand's turn goes on
    expect(director.stage).toBe(2);
    director.stun();
    expect(director.exposed).toEqual([arm, 'face']); // another bell, another chance
  });

  it('waits for a hand in the middle of a move, and counts pawns destroyed meanwhile', () => {
    const { director } = setup();
    for (let i = 0; i < 4; i++) director.pawnDestroyed();
    for (const arm of ARMS) {
      director.update(0.1, (k) => k !== arm); // whichever is next is refused once
      if (director.open !== null) break;
      expect([null, arm]).toContain(director.waiting);
    }
    expect(director.open).not.toBeNull();
    director.hit(director.open as number, false);
    director.pawnDestroyed();
    director.pawnDestroyed();
    director.update(0.1, still);
    expect(director.open).not.toBeNull(); // the fourth counted
  });
});

describe('attack planner', () => {
  const far: Situation = {
    busy: false,
    across: 3,
    distance: 40,
    openEye: null,
    guarding: null,
    roomForPawns: true,
  };
  /** Plays `seconds`, each move keeping Bodhi busy for `length`; returns moves and start times. */
  const play = (
    planner: AttackPlanner,
    seconds: number,
    now: Partial<Situation> = {},
    length = 6,
  ): Array<Move & { at: number }> => {
    const moves: Array<Move & { at: number }> = [];
    let until = 0;
    for (let t = 0; t < seconds; t += 0.05) {
      const move = planner.update(0.05, { ...far, ...now, busy: t < until });
      if (!move) continue;
      moves.push({ ...move, at: t });
      until = t + length;
    }
    return moves;
  };
  const planner = (alive: (arm: number) => boolean = () => true): AttackPlanner => {
    const p = new AttackPlanner(alive, mulberry32(3));
    p.begin();
    return p;
  };

  it('alternates slams with throws and lasers, resting between them', () => {
    const moves = play(planner(), 100);
    expect(moves.slice(0, 6).map((m) => m.action)).toEqual([...ENCOUNTER.order]);
    moves.slice(1).forEach((m, i) => {
      const rest = m.at - (moves[i]?.at ?? 0) - 6;
      expect(rest).toBeGreaterThan(ENCOUNTER.restSeconds - 0.11);
      expect(rest).toBeLessThan(ENCOUNTER.restSeconds + 0.11);
    });
    const slams = moves.filter((m) => m.action === 'slam');
    slams.slice(1).forEach((m, i) => expect(m.arm).not.toBe(slams[i]?.arm));
  });

  it('swipes as soon as the opening wait is over when Branch is close, with the arm on his side, but not back to back', () => {
    const moves = play(planner(), 40, { distance: 5, across: -3 });
    expect(moves[0]).toMatchObject({ arm: 4, action: 'swipe' });
    expect(moves[0]?.at).toBeCloseTo(ENCOUNTER.firstMoveSeconds, 1);
    const swipes = moves.filter((m) => m.action === 'swipe');
    swipes.slice(1).forEach((m, i) => {
      expect(m.at - (swipes[i]?.at ?? 0)).toBeGreaterThan(ENCOUNTER.swipeCooldown - 0.1);
    });
  });

  it('makes do without destroyed arms, the open hand, or room for pawns', () => {
    const only1 = play(
      planner((arm) => arm === 1),
      100,
    );
    expect(new Set(only1.map((m) => m.arm))).toEqual(new Set([1]));
    expect(play(planner(), 200, { openEye: 2 }).some((m) => m.arm === 2)).toBe(false);
    const guarded = play(planner(), 200, { guarding: 1 });
    expect(guarded.some((m) => m.arm === 1 || m.action === 'throw')).toBe(false);
    expect(guarded.length).toBeGreaterThan(10);
    const full = play(planner(), 100, { roomForPawns: false });
    expect(full.some((m) => m.action === 'slam')).toBe(false);
    expect(full.length).toBeGreaterThan(5);
    expect(
      play(
        planner(() => false),
        60,
      ),
    ).toEqual([]);
  });
});

describe('pawns raised together', () => {
  it('stand clear of each other, round the middle', () => {
    expect(pawnOffsets(1)).toEqual([0]);
    const three = pawnOffsets(3);
    expect(three[1]).toBe(0);
    expect((three[1] ?? 0) - (three[0] ?? 0)).toBeGreaterThanOrEqual(2 * PAWN_MARCH.bodyRadius);
  });
});

describe('escalation', () => {
  it('starts as in a Volley, tightens with each revival, and stops at the fifth', () => {
    expect(pressureAfter(0)).toEqual({
      restSeconds: ENCOUNTER.restSeconds,
      eyeSeconds: ENCOUNTER.eyeSeconds,
      faceSeconds: ENCOUNTER.faceSeconds,
      regrowSeconds: ENCOUNTER.regrowSeconds,
    });
    expect(pressureAfter(1)).toEqual({
      restSeconds: 4.5,
      eyeSeconds: 7.25,
      faceSeconds: 7.25,
      regrowSeconds: 80,
    });
    const most = { restSeconds: 2.5, eyeSeconds: 5, faceSeconds: 5, regrowSeconds: 45 };
    expect(pressureAfter(4)).not.toEqual(most);
    expect(pressureAfter(5)).toEqual(most);
    expect(pressureAfter(50)).toEqual(most);
  });

  it('shortens how long an eye stays open', () => {
    const director = new EyeDirector([0, 1], () => true);
    director.begin();
    director.pressure = pressureAfter(5);
    director.skip();
    director.update(0.1, () => true);
    expect(director.open).not.toBeNull();
    director.update(4.9, () => true);
    expect(director.open).not.toBeNull();
    director.update(0.2, () => true);
    expect(director.open).toBeNull();
  });
});
