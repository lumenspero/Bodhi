import { describe, expect, it } from 'vitest';
import { QUALITY_PROFILES, effectivePixelRatio, pickTier } from '../src/core/quality';

describe('pickTier', () => {
  it('starts phones on low', () => {
    expect(pickTier({ mobile: true, logicalCores: 8 })).toBe('low');
  });

  it('starts four-core-or-fewer desktops on medium', () => {
    expect(pickTier({ mobile: false, logicalCores: 4 })).toBe('medium');
  });

  it('starts other desktops on high, and when core count is unknown', () => {
    expect(pickTier({ mobile: false, logicalCores: 12 })).toBe('high');
    expect(pickTier({ mobile: false })).toBe('high');
  });
});

describe('effectivePixelRatio', () => {
  it('caps the device pixel ratio at the tier maximum', () => {
    expect(effectivePixelRatio(3, QUALITY_PROFILES.low)).toBe(1);
    expect(effectivePixelRatio(3, QUALITY_PROFILES.high)).toBe(1.5);
  });

  it('keeps a lower device ratio as it is', () => {
    expect(effectivePixelRatio(1.25, QUALITY_PROFILES.high)).toBe(1.25);
  });

  it('falls back to 1 for invalid ratios', () => {
    expect(effectivePixelRatio(0, QUALITY_PROFILES.high)).toBe(1);
    expect(effectivePixelRatio(Number.NaN, QUALITY_PROFILES.high)).toBe(1);
  });
});
