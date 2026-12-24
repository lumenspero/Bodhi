import { REVIVAL } from '../game/config';

export type RevivalSettings = { -readonly [K in keyof typeof REVIVAL]: number };

export type RevivalPhase = 'fall' | 'pause' | 'gather' | 'swell' | 'burst' | 'flood';

/** The moment of the revival at one time: what the orb, the flood, Bodhi and his arms are doing. */
export interface RevivalMoment {
  phase: RevivalPhase;
  /** How far Bodhi has come apart: 0 whole, 1 gone. */
  dissolve: number;
  /** The orb: its size (1 grown), how far it has moved from the nexus to cover him, how solid. */
  size: number;
  cover: number;
  core: number;
  /** From the burst: how far the shells have flown (0 to 1), and how dry they are (0 to 1). */
  flown: number;
  age: number;
  /** The flood: how far it has run (0 to 1), and how far it has dried (0 to 1). */
  flood: number;
  dry: number;
  flash: number;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const smooth = (x: number): number => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
const easeOut = (x: number, power: number): number => 1 - (1 - clamp01(x)) ** power;

/** When each phase starts, in order, when he can be seen again (the shells are gone), and the end. */
export function revivalTimes(s: RevivalSettings): Record<RevivalPhase | 'seen' | 'end', number> {
  const pause = s.fall;
  const gather = pause + s.pause;
  const swell = gather + s.gather;
  const burst = swell + s.swell;
  const flood = burst + s.burst;
  const seen = flood + s.flood * 0.4;
  return { fall: 0, pause, gather, swell, burst, flood, seen, end: flood + s.flood };
}

/** The revival at `t` seconds. Nothing is carried from frame to frame, so it can be scrubbed. */
export function revivalAt(t: number, s: RevivalSettings): RevivalMoment {
  const at = revivalTimes(s);
  const phase: RevivalPhase =
    t < at.pause
      ? 'fall'
      : t < at.gather
        ? 'pause'
        : t < at.swell
          ? 'gather'
          : t < at.burst
            ? 'swell'
            : t < at.flood
              ? 'burst'
              : 'flood';
  const grown = smooth((t - at.gather) / s.gather);
  const strain = smooth((t - at.swell) / s.swell);
  const throb = Math.sin(t * (5 + 9 * strain)) * s.pulse * (0.4 + strain) * grown;
  const since = t - at.burst;
  const after = s.burst + s.flood;
  const flown = since <= 0 ? 0 : easeOut(since / after, 2.6);
  return {
    phase,
    // He is put together under the burst: the orb's paint has gaps, the burst's covers everything.
    dissolve: since <= 0 ? smooth(t / s.fall) : 1 - smooth(since / s.burst),
    size: grown * (1 + throb + s.strain * strain),
    cover: smooth((t - at.gather) / s.gather / 0.8),
    core: since <= 0 ? smooth(grown * 3) : 1 - smooth(since / s.burst),
    flown,
    // The shells are gone well before the flood is, so he can be seen as his arms come out.
    age: clamp01(since / (at.seen - at.burst)),
    flood: since <= 0 ? 0 : easeOut(since / (s.burst + s.flood * 0.6), 1.6),
    dry: clamp01((t - at.flood - s.flood * 0.1) / (s.flood * 0.9)),
    flash: since <= 0 ? strain * strain * 0.25 : Math.exp(-since * 4.5),
  };
}

/** How far arm number `order` (0 first) has grown out of the nexus: 0 not at all, 1 whole. */
export function armGrowthAt(t: number, order: number, s: RevivalSettings): number {
  const at = revivalTimes(s);
  if (t < at.swell) return t < s.fall ? 1 : 0;
  const start = at.swell + s.swell * s.armStart + order * s.armStagger;
  return easeOut((t - start) / s.armSeconds, 3);
}
