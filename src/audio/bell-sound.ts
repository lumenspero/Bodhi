import type * as THREE from 'three';

/**
 * Bell sound: the hook for when a bell is rung. There is no bell sound yet, so this does nothing.
 *
 * TODO (audio pass): add a recorded bell strike, e.g. `public/audio/dragon_bell.ogg`, and play it
 * here through one shared AudioContext. Things to decide then:
 * - Volume follows `strength` (0 to 1: how hard the arrow hit), and the tail should last about as
 *   long as the visible swing (`BELLS.ringSeconds`, a few seconds).
 * - The two bells should differ a little in pitch (`index` 0 and 1), so they are not a copy.
 * - Position the sound in 3D at `position` (a PannerNode), so a bell far across the room is quiet.
 * - Browsers only start audio after a click; the menu click already counts.
 * main.ts calls `bells.onRing(playBellRing)`, so nothing else needs to change.
 */
export interface BellRing {
  /** Which bell, in the order of `BELLS.positions`. */
  readonly index: number;
  /** Whether the bell had settled: only then does ringing it stun (its cooldown, §bell stun). */
  readonly settled: boolean;
  /** How hard it was hit, 0 to 1. */
  readonly strength: number;
  /** Where the bell hangs now, in world space (a copy, safe to keep). */
  readonly position: THREE.Vector3;
}

/** Intentionally empty until the bell sound exists. */
export const playBellRing: (ring: BellRing) => void = () => undefined;
