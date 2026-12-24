import { describe, expect, it } from 'vitest';
import { DynamicResolution } from '../src/core/dynamic-resolution';

/** Feeds `seconds` of frames at `ms` each; returns the changes it made. */
function run(res: DynamicResolution, ms: number, seconds: number): number[] {
  const changes: number[] = [];
  for (let t = 0; t < seconds * 1000; t += ms) {
    const next = res.sample(ms);
    if (next !== null) changes.push(next);
  }
  return changes;
}

describe('DynamicResolution', () => {
  it('stays at full scale while frames are within budget', () => {
    const res = new DynamicResolution();
    expect(run(res, 30, 10)).toEqual([]);
    expect(res.scale).toBe(1);
  });

  it('steps down one step per window while frames run long, to the floor', () => {
    const res = new DynamicResolution();
    expect(run(res, 50, 1.6)).toEqual([0.9]);
    run(res, 50, 20);
    expect(res.scale).toBe(0.5);
  });

  it('steps back up when there is headroom', () => {
    const res = new DynamicResolution();
    run(res, 50, 5);
    const low = res.scale;
    run(res, 16, 12);
    expect(res.scale).toBeGreaterThan(low);
  });

  it('stops hunting when a higher scale does not fit', () => {
    const res = new DynamicResolution();
    // Full scale runs at 40 ms, 0.9 and below at 20 ms: a naive version flips every few seconds.
    const changes: number[] = [];
    for (let t = 0; t < 300_000;) {
      const ms = res.scale >= 1 ? 40 : 20;
      const next = res.sample(ms);
      if (next !== null) changes.push(next);
      t += ms;
    }
    expect(changes.length).toBeLessThan(14);
    expect(changes.slice(-4).every((c) => c <= 1)).toBe(true);
  });

  it('ignores stalls such as a hidden tab', () => {
    const res = new DynamicResolution();
    for (let i = 0; i < 20; i++) expect(res.sample(1000)).toBeNull();
    expect(res.scale).toBe(1);
  });
});
