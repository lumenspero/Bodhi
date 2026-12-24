import * as THREE from 'three';
import { ENCOUNTER } from '../game/config';
import { type EyeUniforms, eyeUniformsOf } from './eye-material';

/** Timing for the eye animations. Tune by playtest. */
export const EYE_TIMING = {
  /** Exponential approach rate of the eyelid towards its target, per second. */
  lidRatePerSec: 6,
  /** Time for a hit flash to fade to half, in seconds. */
  flashHalfLifeSec: 0.12,
} as const;

const FLASH_EPSILON = 1e-3;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Moves `value` towards `target` at `ratePerSec`. Frame-rate independent, never overshoots. */
export function approach(value: number, target: number, ratePerSec: number, dt: number): number {
  const k = 1 - Math.exp(-ratePerSec * Math.max(0, dt));
  return value + (target - value) * k;
}

/** Halves `value` every `halfLifeSec` seconds. */
export function decayFlash(value: number, dt: number, halfLifeSec: number): number {
  return value * Math.pow(0.5, Math.max(0, dt) / halfLifeSec);
}

interface EyeEntry {
  name: string;
  uniforms: EyeUniforms;
  flash: number;
  /** The eye's own lid (`userData.lid`, e.g. a palm's squint), multiplied into the shared one. */
  mesh: THREE.Object3D;
  /** Its own opening, eased: 1, or less while it is protected (`setGuard`). */
  opening: number;
}

/**
 * Drives the eye uniforms owned by M2.2: the eyelid (shared by every eye under the root), the
 * hit flash (per eye) and the pulse amplitude. Call `update` once per frame. The clock itself is
 * still set by `setEyeTime`.
 */
export class EyeController {
  private readonly eyes: EyeEntry[] = [];
  private open = 1;
  private targetOpen = 1;
  /** While fighting: the eyes that can be hurt; the other palms are shut. */
  private guard: readonly string[] | null = null;
  private pulse = 1;

  constructor(root: THREE.Object3D) {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const uniforms = eyeUniformsOf(obj.material as THREE.Material);
      if (uniforms !== undefined) {
        this.eyes.push({ name: obj.name, uniforms, flash: 0, mesh: obj, opening: 1 });
        obj.userData.lidDriven = true; // so the arms leave the lid to this
        this.pulse = uniforms.uPulse.value;
      }
    });
  }

  /** Number of eye meshes under the root. */
  get eyeCount(): number {
    return this.eyes.length;
  }

  /** Sets the eyelid target: 1 fully open, 0 fully closed. */
  setOpen(target: number): void {
    this.targetOpen = clamp01(target);
  }

  /** Flashes one eye by mesh name, e.g. `eye_face_8`. Returns false when no such eye exists. */
  hit(name: string): boolean {
    const eye = this.eyes.find((candidate) => candidate.name === name);
    if (eye === undefined) return false;
    eye.flash = 1;
    return true;
  }

  /** Sets the pulse amplitude on every eye. Negative values are clamped to 0. */
  setPulse(pulse: number): void {
    this.pulse = Math.max(0, pulse);
    for (const eye of this.eyes) eye.uniforms.uPulse.value = this.pulse;
  }

  /**
   * Shuts every palm eye but those named. A named one, a palm or the face, can be hurt: it opens
   * wide and pulses brightly. Pass `undefined` to open them all as usual (no fight).
   */
  setGuard(open: readonly string[] | undefined): void {
    this.guard = open ?? null;
  }

  /** Flashes every eye at once. */
  hitAll(): void {
    for (const eye of this.eyes) eye.flash = 1;
  }

  /** Advances the eyelid and the flashes by `dt` seconds and writes them to the eye uniforms. */
  update(dt: number): void {
    this.open = approach(this.open, this.targetOpen, EYE_TIMING.lidRatePerSec, dt);
    for (const eye of this.eyes) {
      eye.flash = decayFlash(eye.flash, dt, EYE_TIMING.flashHalfLifeSec);
      if (eye.flash < FLASH_EPSILON) eye.flash = 0;
      const own = eye.mesh.userData.lid as number | undefined;
      const exposed = this.guard?.includes(eye.name) ?? false;
      // Bodhi watches the player throughout: only the palms shut.
      const shut = this.guard !== null && !exposed && !eye.name.startsWith('eye_face');
      const goal = shut ? 0 : 1;
      eye.opening = approach(eye.opening, goal, EYE_TIMING.lidRatePerSec, dt);
      // The exposed eye stays wide even while the rest squint (stunned), so it can still be told.
      eye.uniforms.uOpen.value = (exposed ? 1 : this.open) * (own ?? 1) * eye.opening;
      eye.uniforms.uPulse.value = exposed ? ENCOUNTER.openPulse : this.pulse;
      eye.uniforms.uFlash.value = eye.flash;
    }
  }
}
