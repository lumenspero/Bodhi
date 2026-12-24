export const FIXED_STEP_SECONDS = 1 / 60;
export const MAX_FRAME_SECONDS = 0.25;
/**
 * Most fixed updates one frame may run. When updates cost more than a step's worth of time, catching
 * up only makes the next frame later (a spiral: every frame runs the most steps). Past this, the
 * time owed is dropped: the game slows a little instead of stalling.
 */
export const MAX_STEPS_PER_FRAME = 4;

/**
 * Fixed-timestep accumulator. Frame time is clamped so a stalled tab cannot
 * queue a burst of updates; `alpha` is the leftover fraction for render interpolation.
 */
export class FixedStepClock {
  private accumulator = 0;

  constructor(
    readonly step: number = FIXED_STEP_SECONDS,
    readonly maxFrame: number = MAX_FRAME_SECONDS,
    readonly maxSteps: number = MAX_STEPS_PER_FRAME,
  ) {
    if (!(step > 0) || !(maxFrame > 0)) {
      throw new RangeError('FixedStepClock needs positive step and maxFrame');
    }
  }

  /** Returns how many fixed updates to run for a frame that took `frameSeconds`. */
  advance(frameSeconds: number): number {
    const raw = Number.isFinite(frameSeconds) ? frameSeconds : 0;
    this.accumulator += Math.min(Math.max(raw, 0), this.maxFrame);
    let steps = 0;
    while (this.accumulator >= this.step) {
      this.accumulator -= this.step;
      steps += 1;
    }
    if (steps > this.maxSteps) {
      // Drop the time owed past the cap (the leftover fraction stays, for alpha).
      steps = this.maxSteps;
    }
    return steps;
  }

  get alpha(): number {
    return this.accumulator / this.step;
  }

  reset(): void {
    this.accumulator = 0;
  }
}

export interface LoopHandlers {
  update(stepSeconds: number): void;
  render(alpha: number): void;
}

/** Starts a requestAnimationFrame loop. Returns a function that stops it. */
export function startLoop(handlers: LoopHandlers, clock = new FixedStepClock()): () => void {
  let last: number | null = null;
  let frame = 0;
  let running = true;

  const tick = (now: number): void => {
    if (!running) {
      return;
    }
    const seconds = last === null ? 0 : (now - last) / 1000;
    last = now;
    const steps = clock.advance(seconds);
    for (let i = 0; i < steps; i += 1) {
      handlers.update(clock.step);
    }
    handlers.render(clock.alpha);
    frame = requestAnimationFrame(tick);
  };

  frame = requestAnimationFrame(tick);
  return () => {
    running = false;
    cancelAnimationFrame(frame);
  };
}
