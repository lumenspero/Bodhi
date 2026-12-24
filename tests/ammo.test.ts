import { describe, expect, it } from 'vitest';
import { AMMO, Ammo } from '../src/game/ammo';

describe('Ammo', () => {
  it('starts full with five arrows', () => {
    expect(new Ammo().count).toBe(AMMO.capacity);
    expect(AMMO.capacity).toBe(5);
  });

  it('spends one arrow per shot and refuses when empty', () => {
    const ammo = new Ammo();
    for (let i = 0; i < 5; i++) expect(ammo.spend()).toBe(true);
    expect(ammo.count).toBe(0);
    expect(ammo.spend()).toBe(false);
    expect(ammo.count).toBe(0);
  });

  it('brings arrows back one at a time every 3 seconds while some are left', () => {
    const ammo = new Ammo();
    ammo.spend();
    ammo.spend();
    expect(ammo.update(2.9)).toEqual([]);
    expect(ammo.update(0.2)).toEqual([3]);
    expect(ammo.count).toBe(4);
    expect(ammo.update(2.9)).toEqual([4]);
    expect(ammo.count).toBe(5);
    expect(ammo.update(10)).toEqual([]);
  });

  it('brings all five back together 5 seconds after the last is spent', () => {
    const ammo = new Ammo();
    for (let i = 0; i < 5; i++) ammo.spend();
    expect(ammo.update(4.9)).toEqual([]);
    expect(ammo.count).toBe(0);
    expect(ammo.update(0.2)).toEqual([0, 1, 2, 3, 4]);
    expect(ammo.count).toBe(5);
  });

  it('restarts the 3 second wait on every shot, so steady fire empties the quiver', () => {
    const ammo = new Ammo();
    for (let i = 0; i < 5; i++) {
      expect(ammo.spend()).toBe(true);
      expect(ammo.update(1)).toEqual([]);
    }
    expect(ammo.count).toBe(0);
  });

  it('switches to the all-at-once wait when the last arrow goes mid-refill', () => {
    const ammo = new Ammo();
    for (let i = 0; i < 4; i++) ammo.spend();
    ammo.update(2);
    ammo.spend();
    expect(ammo.secondsToRefill).toBeCloseTo(AMMO.emptyRefillSeconds, 6);
    expect(ammo.update(4.9)).toEqual([]);
    expect(ammo.update(0.2)).toHaveLength(5);
  });
});
