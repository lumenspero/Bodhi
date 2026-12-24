import { describe, expect, it } from 'vitest';
import { BODHI, LIGHTS, POST, ROOM, SHADOW_SIZE } from '../src/game/config';
import { QUALITY_PROFILES } from '../src/core/quality';

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

describe('stage config', () => {
  it('keeps shadow maps as powers of two that grow with quality', () => {
    for (const size of Object.values(SHADOW_SIZE)) {
      expect(isPowerOfTwo(size)).toBe(true);
    }
    expect(SHADOW_SIZE.low).toBeLessThanOrEqual(SHADOW_SIZE.medium);
    expect(SHADOW_SIZE.medium).toBeLessThanOrEqual(SHADOW_SIZE.high);
  });

  it('stands Bodhi inside the room, under the walls', () => {
    expect(ROOM.wallHeight).toBeGreaterThan(BODHI.topArmHeight);
    expect(Math.abs(BODHI.position.z)).toBeLessThan(ROOM.depth);
    expect(Math.abs(BODHI.position.x)).toBeLessThan(ROOM.halfWidth);
  });

  it('keeps post settings in range', () => {
    expect(POST.bloomThreshold).toBeGreaterThanOrEqual(0);
    expect(POST.bloomThreshold).toBeLessThanOrEqual(1);
    expect(POST.vignetteDarkness).toBeGreaterThanOrEqual(0);
    expect(POST.vignetteDarkness).toBeLessThanOrEqual(1);
  });

  it('enables bloom on high but not low', () => {
    expect(QUALITY_PROFILES.low.bloom).toBe(false);
    expect(QUALITY_PROFILES.high.bloom).toBe(true);
  });

  it('lights the key from above and in front of the boss', () => {
    expect(LIGHTS.key.position[1]).toBeGreaterThan(0);
    expect(LIGHTS.key.position[2]).toBeGreaterThan(0);
  });
});
