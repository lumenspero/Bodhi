/**
 * Dynamic resolution: keeps the frame rate at or above a target by lowering the render scale when
 * frames run long, and raising it again when there is headroom. Pure logic, so it can be tested.
 *
 * Frame times are averaged over a window; after any change it waits a full window before judging
 * again, so one slow frame or a resize does not make it hunt. Very long frames (a stalled or
 * hidden tab) are ignored.
 */
export interface DynamicResolutionOptions {
  /** Frames longer than this, on average, lower the scale. 33.3 ms is 30 fps. */
  readonly budgetMs: number;
  /** Frames shorter than this, on average, raise the scale again. */
  readonly headroomMs: number;
  readonly minScale: number;
  readonly maxScale: number;
  readonly step: number;
  /** How long to average over before deciding, in ms. */
  readonly windowMs: number;
  /** Frames longer than this are skipped (stalls, hidden tabs). */
  readonly ignoreAboveMs: number;
}

export const DYNAMIC_RESOLUTION: DynamicResolutionOptions = {
  budgetMs: 1000 / 30,
  headroomMs: 22,
  minScale: 0.5,
  maxScale: 1,
  step: 0.1,
  windowMs: 1500,
  ignoreAboveMs: 250,
};

export class DynamicResolution {
  private current: number;
  private elapsed = 0;
  private frames = 0;
  /** Windows to wait before raising again. Grows each time a raise has to be undone. */
  private raiseWait = 0;
  private waitFor = 4;
  private raisedLast = false;
  private readonly options: DynamicResolutionOptions;

  constructor(options: Partial<DynamicResolutionOptions> = {}) {
    this.options = { ...DYNAMIC_RESOLUTION, ...options };
    this.current = this.options.maxScale;
  }

  get scale(): number {
    return this.current;
  }

  /** Feeds one frame's time. Returns the new scale when it changes, otherwise null. */
  sample(frameMs: number): number | null {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > this.options.ignoreAboveMs)
      return null;
    this.elapsed += frameMs;
    this.frames += 1;
    if (this.elapsed < this.options.windowMs) return null;
    const average = this.elapsed / this.frames;
    this.elapsed = 0;
    this.frames = 0;
    const { budgetMs, headroomMs, minScale, maxScale, step } = this.options;
    let next = this.current;
    if (average > budgetMs) {
      next = Math.max(minScale, this.current - step);
      // A raise that had to be undone means the higher scale does not fit: wait longer next time.
      if (this.raisedLast) this.waitFor = Math.min(this.waitFor * 2, 64);
      this.raiseWait = this.waitFor;
      this.raisedLast = false;
    } else if (average < headroomMs && this.current < maxScale) {
      if (this.raiseWait > 0) this.raiseWait -= 1;
      else {
        next = Math.min(maxScale, this.current + step);
        this.raisedLast = true;
      }
    } else this.raisedLast = false;
    next = Math.round(next * 100) / 100;
    if (next === this.current) return null;
    this.current = next;
    return next;
  }
}
