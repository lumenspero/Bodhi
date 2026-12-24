export type QualityTier = 'low' | 'medium' | 'high';

export interface QualityProfile {
  readonly tier: QualityTier;
  readonly maxPixelRatio: number;
  readonly shadowMapSize: number;
  readonly bloom: boolean;
}

export const QUALITY_PROFILES: Readonly<Record<QualityTier, QualityProfile>> = {
  low: { tier: 'low', maxPixelRatio: 1, shadowMapSize: 512, bloom: false },
  medium: { tier: 'medium', maxPixelRatio: 1.25, shadowMapSize: 1024, bloom: true },
  high: { tier: 'high', maxPixelRatio: 1.5, shadowMapSize: 1024, bloom: true },
};

export interface DeviceHints {
  readonly mobile: boolean;
  readonly logicalCores?: number;
}

/** Phones always start on low; machines with four or fewer cores start on medium. */
export function pickTier(hints: DeviceHints): QualityTier {
  if (hints.mobile) {
    return 'low';
  }
  if (hints.logicalCores !== undefined && hints.logicalCores <= 4) {
    return 'medium';
  }
  return 'high';
}

/** Device pixel ratio capped by the tier, with a safe fallback for bad values. */
export function effectivePixelRatio(devicePixelRatio: number, profile: QualityProfile): number {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) {
    return 1;
  }
  return Math.min(devicePixelRatio, profile.maxPixelRatio);
}
