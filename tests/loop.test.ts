import { describe, expect, it } from 'vitest';
import { FixedStepClock } from '../src/core/loop';

describe('FixedStepClock', () => {
  it('runs whole steps and keeps the remainder as alpha', () => {
    const clock = new FixedStepClock(1 / 60, 0.25);
    expect(clock.advance(1 / 30)).toBe(2);
    expect(clock.alpha).toBeCloseTo(0, 10);
    expect(clock.advance(1 / 120)).toBe(0);
    expect(clock.alpha).toBeCloseTo(0.5, 10);
  });

  it('clamps long frames so a stalled tab cannot burst updates', () => {
    const clock = new FixedStepClock(1 / 60, 0.25, Infinity);
    expect(clock.advance(5)).toBe(15);
  });

  it('runs at most maxSteps a frame and drops the rest, so slow updates cannot spiral', () => {
    const clock = new FixedStepClock(1 / 60, 0.25, 4);
    expect(clock.advance(0.2)).toBe(4);
    // Nothing owed carries over: the next short frame runs only its own steps.
    expect(clock.advance(1 / 60)).toBe(1);
  });

  it('treats negative or non-finite frame times as zero', () => {
    const clock = new FixedStepClock();
    expect(clock.advance(-1)).toBe(0);
    expect(clock.advance(Number.NaN)).toBe(0);
    expect(clock.advance(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('rejects non-positive settings', () => {
    expect(() => new FixedStepClock(0)).toThrow(RangeError);
    expect(() => new FixedStepClock(1 / 60, -1)).toThrow(RangeError);
  });
});
