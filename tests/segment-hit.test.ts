import { describe, expect, it } from 'vitest';
import { segmentSphereHit } from '../src/game/segment-hit';

const o = { x: 0, y: 0, z: 0 };

describe('segmentSphereHit', () => {
  it('finds the entry point along the segment', () => {
    const t = segmentSphereHit({ x: -2, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, o, 1);
    expect(t).toBeCloseTo(0.25);
  });

  it('misses a sphere off to the side', () => {
    expect(segmentSphereHit({ x: -2, y: 1.5, z: 0 }, { x: 2, y: 1.5, z: 0 }, o, 1)).toBeNull();
  });

  it('misses when the sphere lies beyond the segment end', () => {
    expect(segmentSphereHit({ x: -5, y: 0, z: 0 }, { x: -3, y: 0, z: 0 }, o, 1)).toBeNull();
  });

  it('hits at 0 when the segment starts inside', () => {
    expect(segmentSphereHit({ x: 0.2, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, o, 1)).toBe(0);
  });

  it('catches a fast arrow that passes right through in one step', () => {
    const t = segmentSphereHit({ x: 0, y: 0, z: -10 }, { x: 0, y: 0, z: 10 }, o, 0.15);
    expect(t).toBeCloseTo((10 - 0.15) / 20);
  });
});
