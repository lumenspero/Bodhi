import { ENCOUNTER, ESCALATION } from './config';
import { clearOf } from './face-guard';

/** The eye that can be hurt now: an arm's palm eye, Bodhi's face, or none. */
export type OpenEye = number | 'face' | null;
export type Eye = NonNullable<OpenEye>;

/** The fight's times that get shorter as Endless goes on, in seconds (see ENCOUNTER). */
export type Pressure = Record<keyof typeof ESCALATION, number>;

/** How hard the fight is after Bodhi has been brought back this many times (0 in a Volley). */
export function pressureAfter(revivals: number): Pressure {
  const at = (key: keyof typeof ESCALATION): number => {
    const { step, least } = ESCALATION[key];
    return Math.max(least, ENCOUNTER[key] - step * revivals);
  };
  return {
    restSeconds: at('restSeconds'),
    eyeSeconds: at('eyeSeconds'),
    faceSeconds: at('faceSeconds'),
    regrowSeconds: at('regrowSeconds'),
  };
}

/**
 * Which eye opens, and when (§4.4). Every `pawnsPerEye` pawns destroyed open one palm eye for
 * `eyeSeconds`. Two hands take turns: a random one first, then, each time the open one is hit, the
 * other. An eye that is not hit shuts, and the same one is next, after as many pawns again. A hand
 * destroyed opens Bodhi's face for `faceSeconds`, and leaves the pair: the other hand goes on with
 * a new random partner. A bell opens his face too, for one hit, as long as it stuns him. Pure logic.
 */
export class EyeDirector {
  /** The eye open now. */
  open: OpenEye = null;
  /** Bodhi's face hits so far, plus one: later stages bring more pawns. */
  stage = 1;
  /** How long eyes stay open now. */
  pressure = pressureAfter(0);
  /** A hand whose turn has come but that is still moving. */
  waiting: number | null = null;
  /** Stunned by a bell, and his face not hit since. */
  private dazed = false;
  private left = 0;
  private killed = 0;
  /** The hands taking turns; the first is next. */
  private pair: number[] = [];

  constructor(
    private readonly arms: readonly number[],
    private readonly alive: (arm: number) => boolean,
    private readonly random: () => number = Math.random,
  ) {}

  begin(): void {
    this.open = null;
    this.waiting = null;
    this.dazed = false;
    this.stage = 1;
    this.left = 0;
    this.killed = 0;
    this.pair = [];
  }

  /** Pawns destroyed towards the next eye (ones destroyed while an eye is open count too). */
  pawnDestroyed(): void {
    this.killed += 1;
  }

  /** Debug: the next eye opens now. */
  skip(): void {
    this.killed = Math.max(this.killed, ENCOUNTER.pawnsPerEye);
  }

  /** The eyes that can be hurt now. */
  get exposed(): Eye[] {
    const eyes: Eye[] = this.open === null ? [] : [this.open];
    if (this.dazed && this.open !== 'face') eyes.push('face');
    return eyes;
  }

  /** A bell stunned him: his face can be hit, once, until `wake`. */
  stun(): void {
    this.dazed = true;
  }

  wake(): void {
    this.dazed = false;
  }

  /** An exposed eye was hit; `destroyed` if that was its last. */
  hit(eye: Eye, destroyed: boolean): void {
    if (eye === 'face') {
      this.stage += 1;
      this.dazed = false;
      if (this.open === 'face') this.open = null;
      return;
    }
    const { open } = this;
    if (open !== eye) return;
    this.open = null;
    this.pair.reverse();
    if (!destroyed) return;
    this.pair = this.pair.filter((arm) => arm !== open);
    this.open = 'face';
    this.left = this.pressure.faceSeconds;
  }

  /** An arm that is not `still` is mid-move: its eye waits, so it can be aimed at. */
  update(dt: number, still: (arm: number) => boolean): void {
    this.waiting = null;
    if (this.open !== null) {
      this.left -= dt;
      if (this.left <= 0) this.open = null;
      return;
    }
    if (this.killed < ENCOUNTER.pawnsPerEye) return;
    const arm = this.next();
    if (arm === null) return;
    if (!still(arm)) {
      this.waiting = arm;
      return;
    }
    this.killed -= ENCOUNTER.pawnsPerEye;
    this.open = arm;
    this.left = this.pressure.eyeSeconds;
  }

  /** The hand whose turn it is, making up the pair from the hands still there. */
  private next(): number | null {
    this.pair = this.pair.filter(this.alive);
    while (this.pair.length < 2) {
      const free = this.arms.filter((arm) => this.alive(arm) && !this.pair.includes(arm));
      const pick = free[Math.floor(this.random() * free.length)];
      if (pick === undefined) break;
      this.pair.push(pick);
    }
    return this.pair[0] ?? null;
  }
}

export interface Move {
  arm: number;
  action: 'slam' | 'throw' | 'laser' | 'swipe';
}

export interface Situation {
  /** An arm is acting, or settling back to its idle. */
  busy: boolean;
  /** Branch's position from Bodhi: across (positive toward +x) and how far away, in metres. */
  across: number;
  distance: number;
  /** The hand with its eye open: it holds still to be shot at. */
  openEye: OpenEye;
  /** The arm covering his face, or on its way back; or null. */
  guarding: number | null;
  /** Whether another pawn may come (the cap). */
  roomForPawns: boolean;
}

/**
 * What Bodhi does next. His moves follow `ENCOUNTER.order`, each starting `restSeconds` after the
 * arm of the last one is back at rest, so they never overlap. Branch coming within `swipeRange` is
 * swiped at instead, whatever the wait, at most every `swipeCooldown`. A move that cannot be made
 * (its hand is destroyed, guarding, or its eye is open, or there is no room for pawns) gives way to another.
 * Nor does one cross the hand covering his face, but for a swipe: that hand goes down instead.
 * Pure logic.
 */
export class AttackPlanner {
  /** How long he rests between moves now. */
  pressure = pressureAfter(0);
  private rest = 0;
  private swipeWait = 0;
  private step = 0;
  private lastSlam = -1;

  constructor(
    private readonly alive: (arm: number) => boolean,
    private readonly random: () => number = Math.random,
  ) {}

  begin(): void {
    this.rest = ENCOUNTER.firstMoveSeconds;
    this.swipeWait = ENCOUNTER.firstMoveSeconds;
    this.step = 0;
    this.lastSlam = -1;
  }

  /** The move to start now, or null. */
  update(dt: number, now: Situation): Move | null {
    this.swipeWait -= dt;
    if (now.busy) return null;
    this.rest -= dt;
    const free = (arm: number): boolean =>
      this.alive(arm) && arm !== now.openEye && arm !== now.guarding;
    if (now.distance <= ENCOUNTER.swipeRange && this.swipeWait <= 0) {
      const arm = swipeArm(now.across, free);
      if (arm !== null) {
        this.swipeWait = ENCOUNTER.swipeCooldown;
        this.rest = this.pressure.restSeconds;
        return { arm, action: 'swipe' };
      }
    }
    if (this.rest > 0) return null;
    const wanted = ENCOUNTER.order[this.step % ENCOUNTER.order.length] ?? 'slam';
    for (const action of [wanted, 'slam', 'throw', 'laser'] as const) {
      const arm = this.armFor(action, now, free);
      if (arm === null) continue;
      this.step += 1;
      this.rest = this.pressure.restSeconds;
      return { arm, action };
    }
    return null;
  }

  private armFor(
    action: 'slam' | 'throw' | 'laser',
    now: Situation,
    free: (arm: number) => boolean,
  ): number | null {
    const { guarding } = now;
    const clear = (arm: number): boolean =>
      free(arm) && (guarding === null || clearOf({ arm, action }, guarding));
    if (action === 'laser') return clear(2) ? 2 : null;
    if (action === 'throw') {
      const [near, far] = now.across < 0 ? [1, 3] : [3, 1];
      return clear(near) ? near : clear(far) ? far : null;
    }
    if (!now.roomForPawns) return null;
    const arms = [0, 1, 2, 3, 4].filter(clear);
    const others = arms.filter((arm) => arm !== this.lastSlam);
    const from = others.length > 0 ? others : arms;
    const arm = from[Math.floor(this.random() * from.length)];
    if (arm === undefined) return null;
    this.lastSlam = arm;
    return arm;
  }
}

/** The swiping arm that reaches Branch: arm 0 covers +x and arm 4 -x, both the middle. */
function swipeArm(across: number, free: (arm: number) => boolean): number | null {
  const [near, far] = across >= 0 ? [0, 4] : [4, 0];
  if (free(near)) return near;
  return Math.abs(across) < 2 && free(far) ? far : null;
}

/** Where `count` pawns rise around a slam, side by side: offsets across, in metres. */
export function pawnOffsets(count: number, spacing: number = ENCOUNTER.pawnSpacing): number[] {
  return Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * spacing);
}
