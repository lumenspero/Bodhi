import { describe, expect, it } from 'vitest';
import {
  bandOf,
  capsuleGap,
  handGap,
  segmentDistance,
  type Capsule,
  type CapsuleList,
} from '../src/actors/hand-capsules';

const v = (x: number, y: number, z: number): { x: number; y: number; z: number } => ({ x, y, z });

describe('hand capsules', () => {
  it('measures segment distances for parallel, crossing, end-to-end and point cases', () => {
    expect(segmentDistance(v(0, 0, 0), v(1, 0, 0), v(0, 1, 0), v(1, 1, 0))).toBeCloseTo(1);
    expect(segmentDistance(v(-1, 0, 0), v(1, 0, 0), v(0, -1, 2), v(0, 1, 2))).toBeCloseTo(2);
    expect(segmentDistance(v(0, 0, 0), v(1, 0, 0), v(3, 0, 0), v(4, 0, 0))).toBeCloseTo(2);
    expect(segmentDistance(v(0, 0, 0), v(0, 0, 0), v(0, 3, 0), v(0, 3, 0))).toBeCloseTo(3);
    expect(segmentDistance(v(0, 0, 0), v(0, 0, 0), v(-1, 2, 0), v(1, 2, 0))).toBeCloseTo(2);
    expect(segmentDistance(v(0, 0, 0), v(2, 0, 0), v(1, -1, 0), v(1, 1, 0))).toBeCloseTo(0);
  });

  it('gives surface gaps, negative when capsules overlap', () => {
    const a: Capsule = { a: v(0, 0, 0), b: v(0, 1, 0), radius: 0.1 };
    const b: Capsule = { a: v(0.5, 0, 0), b: v(0.5, 1, 0), radius: 0.1 };
    const c: Capsule = { a: v(0.15, 0, 0), b: v(0.15, 1, 0), radius: 0.1 };
    expect(capsuleGap(a, b)).toBeCloseTo(0.3);
    expect(capsuleGap(a, c)).toBeCloseTo(-0.05);
  });

  it('finds the closest pair between two hands', () => {
    const h1: Capsule[] = [
      { a: v(0, 0, 0), b: v(0, 1, 0), radius: 0.05 },
      { a: v(1, 0, 0), b: v(1, 1, 0), radius: 0.05 },
    ];
    const h2: Capsule[] = [
      { a: v(5, 0, 0), b: v(5, 1, 0), radius: 0.05 },
      { a: v(1.2, 0, 0), b: v(1.2, 1, 0), radius: 0.05 },
    ];
    const g = handGap(h1, h2);
    expect(g.i).toBe(1);
    expect(g.j).toBe(1);
    expect(g.gap).toBeCloseTo(0.1);
  });

  it('bands gaps like the Blender check', () => {
    expect(bandOf(-0.001, 0.03)).toBe('red');
    expect(bandOf(0.01, 0.03)).toBe('amber');
    expect(bandOf(0.05, 0.03)).toBe('green');
  });
});

describe('handGap shortcuts', () => {
  /** Repeatable 0..1 values. */
  const random = (seed: number) => (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const hand = (next: () => number, x: number): Capsule[] =>
    Array.from({ length: 20 }, () => {
      const a = { x: x + next() * 0.4, y: next() * 0.4, z: next() * 0.4 };
      const b = { x: a.x + next() * 0.1, y: a.y + next() * 0.1, z: a.z + next() * 0.1 };
      return { a, b, radius: 0.005 + next() * 0.03 };
    });

  it('finds the same closest pair as checking every pair', () => {
    const next = random(42);
    for (let run = 0; run < 200; run++) {
      const h1 = hand(next, 0);
      const h2 = hand(next, next() * 0.6);
      let gap = Infinity;
      let pair = [-1, -1];
      h1.forEach((c1, i) =>
        h2.forEach((c2, j) => {
          const g = capsuleGap(c1, c2);
          if (g < gap) {
            gap = g;
            pair = [i, j];
          }
        }),
      );
      const found = handGap(h1, h2);
      if (found.i < 0) {
        expect(found.gap).toBeLessThanOrEqual(gap); // far apart: a lower bound
        continue;
      }
      expect(found.gap).toBe(gap);
      expect([found.i, found.j]).toEqual(pair);
    }
  });

  it('measures a kept list again once its bounds are cleared', () => {
    const at = (x: number): Capsule => ({
      a: { x, y: 0, z: 0 },
      b: { x, y: 1, z: 0 },
      radius: 0.1,
    });
    const moving: CapsuleList = Object.assign([at(0.5)], { bounds: undefined });
    expect(handGap([at(0)], moving).gap).toBeCloseTo(0.3);
    moving[0] = at(0.3);
    moving.bounds = undefined;
    expect(handGap([at(0)], moving).gap).toBeCloseTo(0.1);
  });
});
