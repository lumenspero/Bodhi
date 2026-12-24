/** Stick and key axes, before any game meaning is applied. Forward is +z, right is +x. */
export interface MoveAxes {
  x: number;
  z: number;
}

/** Keyboard WASD or arrows for move, Q and E for vertical (free cam). */
export function keyAxes(keys: ReadonlySet<string>): MoveAxes & { up: number } {
  const has = (...names: string[]): boolean => names.some((name) => keys.has(name));
  return {
    x: (has('d', 'D', 'ArrowRight') ? 1 : 0) - (has('a', 'A', 'ArrowLeft') ? 1 : 0),
    z: (has('w', 'W', 'ArrowUp') ? 1 : 0) - (has('s', 'S', 'ArrowDown') ? 1 : 0),
    up: (has('e', 'E') ? 1 : 0) - (has('q', 'Q') ? 1 : 0),
  };
}

/** Scales a stick vector so that a deflection inside the dead zone reads as zero. Max length 1. */
export function applyStick(x: number, y: number, deadZone: number): MoveAxes {
  const magnitude = Math.hypot(x, y);
  if (magnitude <= deadZone) return { x: 0, z: 0 };
  const scale = (Math.min(magnitude, 1) - deadZone) / (1 - deadZone) / magnitude;
  return { x: x * scale, z: -y * scale };
}

/** Caps a move vector at length 1, so diagonals are not faster than straight lines. */
export function limitLength(move: MoveAxes): MoveAxes {
  const length = Math.hypot(move.x, move.z);
  if (length <= 1) return move;
  return { x: move.x / length, z: move.z / length };
}

export interface ControlState {
  move: MoveAxes;
  /** Mouse or touch look since the last snapshot, in pixels. */
  look: { dx: number; dy: number };
  /** RMB held, or the aim toggle on. */
  aiming: boolean;
  /** LMB or Space was pressed since the last snapshot. */
  fire: boolean;
  /** LMB, Space or the touch FIRE button is held now. Letting go looses the drawn arrow. */
  fireHeld: boolean;
  /** Free cam vertical: +1 up, -1 down. */
  up: number;
}

const STICK_RADIUS_PX = 60;
const STICK_DEAD_ZONE = 0.15;

/**
 * Desktop and touch input (§4.6). WASD or arrows move. While look is captured (play and free cam),
 * the mouse is pointer-locked and always steers the camera and reticle; RMB holds aim (zoom), and
 * LMB or Space fires. The first click only captures the mouse. On touch, a left-half stick moves
 * and a right-half drag looks. Call `snapshot()` once per frame.
 */
export class Controls {
  private readonly keys = new Set<string>();
  private aimHeld = false;
  private aimToggled = false;
  private firePending = false;
  private lmbHeld = false;
  private spaceHeld = false;
  private touchFireHeld = false;
  private captureWanted = false;
  private lockLost: (() => void) | null = null;
  private lookDx = 0;
  private lookDy = 0;
  private stickPointer: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private stickVector: MoveAxes = { x: 0, z: 0 };
  private lookPointer: number | null = null;
  private lookLast = { x: 0, y: 0 };
  private readonly disposers: Array<() => void> = [];

  constructor(private readonly canvas: HTMLElement) {
    this.listen(window, 'keydown', (e) => this.onKey(e as KeyboardEvent));
    this.listen(window, 'keyup', (e) => {
      const key = (e as KeyboardEvent).key;
      this.keys.delete(key);
      if (key === ' ') this.spaceHeld = false;
    });
    this.listen(window, 'blur', () => {
      this.keys.clear();
      this.lmbHeld = false;
      this.spaceHeld = false;
    });
    this.listen(canvas, 'contextmenu', (e) => e.preventDefault());
    this.listen(canvas, 'pointerdown', (e) => this.onDown(e as PointerEvent));
    this.listen(canvas, 'pointermove', (e) => this.onMove(e as PointerEvent));
    this.listen(window, 'pointerup', (e) => this.onUp(e as PointerEvent));
    this.listen(window, 'pointercancel', (e) => this.onUp(e as PointerEvent));
    this.listen(document, 'pointerlockchange', () => {
      if (!this.locked) {
        this.aimHeld = false;
        if (this.captureWanted) this.lockLost?.();
      }
    });
  }

  /** True while the mouse is captured by the canvas. */
  get locked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  /**
   * Turns mouse capture on (play, free cam) or off (menus). Turning it on captures at once when
   * called from a key or click; otherwise the next click on the canvas captures.
   */
  setCapture(wanted: boolean): void {
    this.captureWanted = wanted;
    if (wanted) this.capture();
    else if (this.locked) document.exitPointerLock();
    if (!wanted) {
      this.aimHeld = false;
      this.firePending = false;
      this.lmbHeld = false;
      this.spaceHeld = false;
    }
  }

  /** Called when the browser releases the mouse while capture is wanted (the player pressed Esc). */
  onLockLost(callback: () => void): void {
    this.lockLost = callback;
  }

  /** The touch FIRE button: pressing draws, letting go looses. */
  setTouchFire(held: boolean): void {
    if (held && !this.touchFireHeld) this.firePending = true;
    this.touchFireHeld = held;
  }

  /** Turns aim on or off by toggle, for touch (where RMB is not available). */
  toggleAim(): void {
    this.aimToggled = !this.aimToggled;
  }

  /** Reads the current input and clears the per-frame parts (look delta and fire). */
  snapshot(): ControlState {
    const keys = keyAxes(this.keys);
    const stick = this.stickPointer !== null ? this.stickVector : { x: 0, z: 0 };
    const keyboardMove = limitLength({ x: keys.x, z: keys.z });
    const move = Math.hypot(stick.x, stick.z) > 0 ? limitLength(stick) : keyboardMove;
    const state: ControlState = {
      move,
      look: { dx: this.lookDx, dy: this.lookDy },
      aiming: this.aimHeld || this.aimToggled,
      fire: this.firePending,
      fireHeld: this.lmbHeld || this.spaceHeld || this.touchFireHeld,
      up: keys.up,
    };
    this.lookDx = 0;
    this.lookDy = 0;
    this.firePending = false;
    return state;
  }

  dispose(): void {
    for (const off of this.disposers) off();
    this.disposers.length = 0;
  }

  private onDown(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      const left = e.clientX < window.innerWidth / 2;
      if (left && this.stickPointer === null) {
        this.stickPointer = e.pointerId;
        this.stickOrigin = { x: e.clientX, y: e.clientY };
        this.stickVector = { x: 0, z: 0 };
      } else if (!left && this.lookPointer === null) {
        this.lookPointer = e.pointerId;
        this.lookLast = { x: e.clientX, y: e.clientY };
      }
      return;
    }
    if (!this.captureWanted) return;
    // The first click only captures the mouse, so it does not loose an arrow by surprise.
    if (!this.locked) {
      this.capture();
      if (e.button === 2) this.aimHeld = true;
      return;
    }
    if (e.button === 0) {
      this.firePending = true;
      this.lmbHeld = true;
    } else if (e.button === 2) this.aimHeld = true;
  }

  private onMove(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      if (e.pointerId === this.stickPointer) {
        const dx = (e.clientX - this.stickOrigin.x) / STICK_RADIUS_PX;
        const dy = (e.clientY - this.stickOrigin.y) / STICK_RADIUS_PX;
        this.stickVector = applyStick(dx, dy, STICK_DEAD_ZONE);
      } else if (e.pointerId === this.lookPointer) {
        this.lookDx += e.clientX - this.lookLast.x;
        this.lookDy += e.clientY - this.lookLast.y;
        this.lookLast = { x: e.clientX, y: e.clientY };
      }
      return;
    }
    if (this.locked) {
      this.lookDx += e.movementX;
      this.lookDy += e.movementY;
    }
  }

  private onUp(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      if (e.pointerId === this.stickPointer) {
        this.stickPointer = null;
        this.stickVector = { x: 0, z: 0 };
      }
      if (e.pointerId === this.lookPointer) this.lookPointer = null;
      return;
    }
    if (e.button === 0) this.lmbHeld = false;
    if (e.button === 2) this.aimHeld = false;
  }

  private onKey(e: KeyboardEvent): void {
    this.keys.add(e.key);
    if (!this.captureWanted) return;
    if (e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) this.firePending = true;
      this.spaceHeld = true;
    }
    // Arrow keys move the player; stop them scrolling the page.
    if (e.key.startsWith('Arrow')) e.preventDefault();
  }

  private capture(): void {
    if (this.locked || window.matchMedia('(pointer: coarse)').matches) return;
    // Chrome returns a promise that rejects without a user gesture; the next click retries.
    const request = this.canvas.requestPointerLock?.() as unknown;
    if (request instanceof Promise) request.catch(() => undefined);
  }

  private listen(target: EventTarget, type: string, handler: (e: Event) => void): void {
    target.addEventListener(type, handler);
    this.disposers.push(() => target.removeEventListener(type, handler));
  }
}
