import { BELL_STUN } from './config';

const ease = (t: number): number => t * t * (3 - 2 * t);

/**
 * The stun a ringing bell puts on Bodhi, his arms and the marching pawns. They run on game time
 * multiplied by `pace`, which eases to 0 as the bell strikes, holds, and eases back; meanwhile they
 * shudder by `tremor`, hard at the strike and then faintly. Another ring starts the hold again.
 */
export class BellStun {
  /** Seconds of hold left. */
  private hold = 0;
  /** 1 moving, 0 stopped (before easing). */
  private speed = 1;
  /** 1 at a strike, dying away. */
  private strike = 0;
  /** The shudder's own clock, in seconds. */
  seconds = 0;

  /** Starts the stun, or starts it again in full. */
  ring(): void {
    this.hold = BELL_STUN.holdSeconds;
    this.strike = 1;
  }

  /** Shakes them hard again without a longer stun: how they take an arrow while stunned. */
  jolt(): void {
    if (this.active) this.strike = 1;
  }

  /** Ends it at once (a new game). */
  clear(): void {
    this.hold = 0;
    this.speed = 1;
    this.strike = 0;
  }

  /** From the strike until they are back at full speed. */
  get active(): boolean {
    return this.hold > 0 || this.speed < 1;
  }

  /** How fast their time runs: 1 normal, 0 stopped. */
  get pace(): number {
    return ease(this.speed);
  }

  /** How hard they shudder, 0 to 1. */
  get tremor(): number {
    const { tremble } = BELL_STUN;
    return (1 - this.pace) * (tremble + (1 - tremble) * this.strike);
  }

  update(dt: number): void {
    this.seconds += dt;
    this.strike *= Math.exp(-dt / BELL_STUN.strikeFade);
    if (this.hold > 0) {
      this.hold = Math.max(0, this.hold - dt);
      this.speed = Math.max(0, this.speed - dt / BELL_STUN.stopSeconds);
    } else {
      this.speed = Math.min(1, this.speed + dt / BELL_STUN.wakeSeconds);
    }
  }
}
