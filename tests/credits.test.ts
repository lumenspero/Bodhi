import { describe, expect, it } from 'vitest';
import { rollSeconds } from '../src/ui/credits';

describe('credits roll', () => {
  it('climbs at one speed, however long the credits are', () => {
    const speed = (height: number): number => (height + 800) / rollSeconds(height, 800);
    expect(speed(3000)).toBeCloseTo(speed(600));
    expect(rollSeconds(3000, 800)).toBeGreaterThan(rollSeconds(600, 800));
  });
});
