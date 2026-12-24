import { describe, expect, it } from 'vitest';
import { FACE_GUARD } from '../src/game/config';
import { clearOf, FaceGuard, type Threat } from '../src/game/face-guard';

const calm: Threat = {
  exposed: false,
  aimed: false,
  across: 0,
  free: () => true,
  wanted: () => false,
};
const aimed = { ...calm, aimed: true };

describe('face guard', () => {
  it('raises a hand when aimed at, and keeps it up a moment after', () => {
    const guard = new FaceGuard();
    expect(guard.update(0.1, calm)).toBeNull();
    const arm = guard.update(0.1, aimed);
    expect(arm).not.toBeNull();
    expect(guard.update(FACE_GUARD.lingerSeconds - 0.1, calm)).toBe(arm);
    expect(guard.update(0.2, calm)).toBeNull();
  });

  it('picks the hand on his side, and keeps it as Branch moves', () => {
    const at = (across: number): number | null => new FaceGuard().update(0.1, { ...aimed, across });
    expect([at(-10), at(0), at(10)]).toEqual([1, 2, 3]);
    const guard = new FaceGuard();
    guard.update(0.1, { ...aimed, across: -10 });
    expect(guard.update(0.1, { ...aimed, across: 10 })).toBe(1);
  });

  it('makes do with whichever hand is free, or none', () => {
    const only = (arm: number): Threat => ({ ...aimed, across: -10, free: (k) => k === arm });
    expect(new FaceGuard().update(0.1, only(2))).toBe(2);
    expect(new FaceGuard().update(0.1, only(0))).toBeNull();
  });

  it('keeps clear of the attacks that cross his front', () => {
    expect(clearOf(null, 1)).toBe(true);
    expect(clearOf({ arm: 2, action: 'slam' }, 1)).toBe(true);
    expect(clearOf({ arm: 2, action: 'slam' }, 3)).toBe(false);
    expect(clearOf({ arm: 0, action: 'swipe' }, 2)).toBe(false);
    expect(clearOf({ arm: 4, action: 'hurt' }, 2)).toBe(true);
  });

  it('gives way when the face can be hurt, or the hand is needed', () => {
    const guard = new FaceGuard();
    guard.update(0.1, aimed);
    expect(guard.update(0.1, { ...aimed, exposed: true })).toBeNull();
    expect(guard.update(0.1, aimed)).toBe(2);
    expect(guard.update(0.1, { ...aimed, wanted: (k) => k === 2 })).toBeNull();
  });
});
