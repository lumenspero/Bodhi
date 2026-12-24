import { describe, expect, it } from 'vitest';
import { accentPositions } from '../src/game/room';

describe('accentPositions', () => {
  it('places an accent every 10 m along a 54 m wall, clear of the corners', () => {
    expect(accentPositions(27, 10, 2)).toEqual([-20, -10, 0, 10, 20]);
  });

  it('keeps a panel off the corner when the spacing lands near it', () => {
    expect(accentPositions(10.5, 10, 2)).toEqual([0]);
  });
});
