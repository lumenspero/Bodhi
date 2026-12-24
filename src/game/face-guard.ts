import { FACE_GUARD } from './config';

/**
 * The hands that can cover the face while an arm acts, without the two passing through each other
 * (measured in the game, hand to hand). A swipe or a throw sweeps across his front: none can.
 */
const CLEAR: Record<string, readonly (readonly number[])[]> = {
  slam: [[1, 2], [2, 3], [1], [1, 2], [2, 3]],
  laser: [[], [], [1]],
  swipe: [],
  throw: [],
};

/** Whether `guard` can cover the face during an arm's action (null: none in progress). */
export function clearOf(
  move: Readonly<{ arm: number; action: string }> | null,
  guard: number,
): boolean {
  if (!move) return true;
  const hands = CLEAR[move.action];
  return hands ? (hands[move.arm]?.includes(guard) ?? false) : move.arm !== guard;
}

export interface Threat {
  /** Bodhi's face can be hurt now: he does not, or cannot, cover it. */
  exposed: boolean;
  /** Branch has an arrow drawn on the face. */
  aimed: boolean;
  /** Branch's position across from Bodhi, in metres (positive toward +x). */
  across: number;
  /** Whether an arm can cover the face: it is there, at rest, and in no one's way. */
  free: (arm: number) => boolean;
  /** Whether the arm now covering must go back: it is destroyed, in the way, or its eye is due. */
  wanted: (arm: number) => boolean;
}

/**
 * Which hand covers Bodhi's face. One goes up as Branch draws on the face, and stays a moment after
 * he looks away or shoots, so the arrow on its way is met. Never while the face can be hurt.
 * Pure logic.
 */
export class FaceGuard {
  /** The arm to hold up now, or null. */
  arm: number | null = null;
  private linger = 0;

  begin(): void {
    this.arm = null;
    this.linger = 0;
  }

  update(dt: number, now: Threat): number | null {
    if (now.exposed || (this.arm !== null && now.wanted(this.arm))) {
      this.begin();
      return null;
    }
    this.linger = now.aimed ? FACE_GUARD.lingerSeconds : this.linger - dt;
    if (this.linger <= 0) this.arm = null;
    else if (this.arm === null && now.aimed) this.arm = pick(now);
    return this.arm;
  }
}

/** The hand on Branch's side, the upper one if he is in front, or whichever is free. */
function pick({ across, free }: Threat): number | null {
  const side = across < 0 ? [1, 3] : [3, 1];
  const order = Math.abs(across) < FACE_GUARD.middle ? [2, ...side] : [...side, 2];
  return order.find(free) ?? null;
}
