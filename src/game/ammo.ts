/** Branch's arrows (M4 ammo): five in the quiver, and a magical refill. */
export const AMMO = {
  capacity: 5,
  /**
   * While some arrows are left, the first comes back this long after the last shot, then one more
   * each time again, in seconds. Every shot restarts the wait, so steady fire empties the quiver.
   */
  refillSeconds: 3,
  /** Once all are spent, they all come back together after this long, in seconds. */
  emptyRefillSeconds: 5,
} as const;

/**
 * The arrows Branch has: the ones in the quiver plus one on the string. Spending one restarts the
 * refill wait: `refillSeconds` after the last shot one arrow comes back, then one more every
 * `refillSeconds` until full. If the last arrow goes, the refill waits
 * `emptyRefillSeconds` and returns all of them at once. No three.js, so it can be tested.
 */
export class Ammo {
  private arrows: number;
  private timer = 0;
  private empty = false;

  constructor(
    readonly capacity: number = AMMO.capacity,
    private readonly refillSeconds: number = AMMO.refillSeconds,
    private readonly emptyRefillSeconds: number = AMMO.emptyRefillSeconds,
  ) {
    this.arrows = capacity;
  }

  /** Back to a full quiver (a new game). */
  reset(): void {
    this.arrows = this.capacity;
    this.timer = 0;
    this.empty = false;
  }

  /** Arrows left, 0 to capacity. */
  get count(): number {
    return this.arrows;
  }

  /** Seconds until the next arrow (or the full set) comes back; 0 when full. */
  get secondsToRefill(): number {
    return this.arrows >= this.capacity ? 0 : Math.max(0, this.timer);
  }

  /** Spends one arrow. Returns false, and changes nothing, when there are none. */
  spend(): boolean {
    if (this.arrows <= 0) return false;
    this.arrows -= 1;
    if (this.arrows === 0) {
      this.empty = true;
      this.timer = this.emptyRefillSeconds;
    } else {
      this.timer = this.refillSeconds;
    }
    return true;
  }

  /** Runs the refill. Returns the slots (0-based) that came back during this step, if any. */
  update(dt: number): number[] {
    const back: number[] = [];
    if (this.arrows >= this.capacity) return back;
    this.timer -= Math.max(0, dt);
    while (this.timer <= 0 && this.arrows < this.capacity) {
      if (this.empty) {
        for (let slot = this.arrows; slot < this.capacity; slot++) back.push(slot);
        this.arrows = this.capacity;
        this.empty = false;
      } else {
        back.push(this.arrows);
        this.arrows += 1;
        this.timer += this.refillSeconds;
      }
    }
    if (this.arrows >= this.capacity) this.timer = 0;
    return back;
  }
}
