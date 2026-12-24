import { describe, expect, it } from 'vitest';
import { applyStick, keyAxes, limitLength } from '../src/input/controls';

describe('keyAxes', () => {
  it('maps WASD and arrows to move, forward is +z', () => {
    expect(keyAxes(new Set(['w']))).toEqual({ x: 0, z: 1, up: 0 });
    expect(keyAxes(new Set(['ArrowLeft']))).toEqual({ x: -1, z: 0, up: 0 });
    expect(keyAxes(new Set(['D', 'S']))).toEqual({ x: 1, z: -1, up: 0 });
  });

  it('cancels opposite keys and maps Q and E to vertical', () => {
    expect(keyAxes(new Set(['a', 'd'])).x).toBe(0);
    expect(keyAxes(new Set(['e'])).up).toBe(1);
    expect(keyAxes(new Set(['q'])).up).toBe(-1);
  });
});

describe('applyStick', () => {
  it('reads a deflection inside the dead zone as zero', () => {
    expect(applyStick(0.05, 0.05, 0.15)).toEqual({ x: 0, z: 0 });
  });

  it('maps stick up to forward (+z) and caps at length 1', () => {
    const up = applyStick(0, -1, 0.15);
    expect(up.z).toBeCloseTo(1, 6);
    expect(Math.hypot(up.x, up.z)).toBeLessThanOrEqual(1 + 1e-9);
  });
});

describe('limitLength', () => {
  it('keeps diagonals no faster than straight lines', () => {
    const d = limitLength({ x: 1, z: 1 });
    expect(Math.hypot(d.x, d.z)).toBeCloseTo(1, 6);
  });

  it('leaves short vectors alone', () => {
    expect(limitLength({ x: 0.3, z: 0 })).toEqual({ x: 0.3, z: 0 });
  });
});
