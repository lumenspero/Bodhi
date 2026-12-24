import { ARENA, PLAYER_MOVE } from './config';
import { clampToArena, type Floor } from './arena';
import type { MoveAxes } from '../input/controls';

/** A locomotion choice: the clip, and how far the body turns from the camera's facing (radians). */
export interface MoveChoice {
  clip: string;
  /** Body yaw minus camera yaw. Positive turns left, the yaw convention. */
  turn: number;
}

/** The band either side of pure sideways that keeps the strafe clips, in radians. */
const STRAFE_BAND = Math.PI / 8;

/**
 * Picks the clip and body turn for a move. Aimed, the body faces the reticle and the four aim
 * walks cover the directions. Unaimed, the body turns toward the run: forward and forward
 * diagonals play the forward run facing the way Branch goes, back and back diagonals play the back
 * run facing away from it, and pure sideways keeps the strafes.
 */
export function pickMove(aiming: boolean, move: MoveAxes): MoveChoice {
  const moving = Math.hypot(move.x, move.z) > 0.1;
  if (!moving) return { clip: aiming ? 'aim_hold' : 'idle', turn: 0 };
  const forwardDominant = Math.abs(move.z) >= Math.abs(move.x);
  if (aiming) {
    if (forwardDominant) return { clip: move.z > 0 ? 'aim_walk_fwd' : 'aim_walk_back', turn: 0 };
    return { clip: move.x > 0 ? 'aim_walk_right' : 'aim_walk_left', turn: 0 };
  }
  // Angle of the move from straight ahead: 0 forward, +pi/2 right, +-pi back.
  const angle = Math.atan2(move.x, move.z);
  const side = Math.abs(Math.abs(angle) - Math.PI / 2);
  if (side < STRAFE_BAND) return { clip: angle > 0 ? 'strafe_right' : 'strafe_left', turn: 0 };
  if (Math.abs(angle) < Math.PI / 2) return { clip: 'run_fwd', turn: -angle };
  // Back runs face away from the move: turn by the move's angle from straight back.
  const fromBack = angle > 0 ? angle - Math.PI : angle + Math.PI;
  return { clip: 'run_back', turn: -fromBack };
}

/** The clip for a move (see `pickMove`). */
export function pickClip(aiming: boolean, move: MoveAxes): string {
  return pickMove(aiming, move).clip;
}

/** How fast the body turns toward its run direction, per second (exponential). */
const BODY_TURN_RATE = 12;

/**
 * The player on the arena floor (§4.8). Move is camera-relative: forward is where the camera
 * looks. Each move runs at its clip's ground speed (PLAYER_MOVE.clipSpeed), so the feet match the
 * floor. Mouse or touch look turns the yaw and pitch. The position is clamped to the arena.
 */
export class Player {
  readonly position: Floor;
  /** Facing around Y in radians, the same convention as the OTS rig. 0 faces +z. */
  yaw: number;
  /** Look up and down in radians, for the camera and the reticle. Positive looks up. */
  pitch = 0;
  /** The body's facing: the camera yaw plus the turn toward a diagonal run (`pickMove`). */
  bodyYaw: number;

  constructor(start: Floor = ARENA.playerStart, yaw: number = ARENA.playerYaw) {
    this.position = clampToArena(start);
    this.yaw = yaw;
    this.bodyYaw = yaw;
  }

  /** Applies look (mouse or touch pixels) and one step of move. `pace` scales the move (sludge). */
  update(dt: number, move: MoveAxes, aiming: boolean, lookDx: number, lookDy = 0, pace = 1): void {
    this.yaw -= lookDx * PLAYER_MOVE.lookSensitivity;
    this.pitch = Math.min(
      PLAYER_MOVE.pitchMax,
      Math.max(PLAYER_MOVE.pitchMin, this.pitch - lookDy * PLAYER_MOVE.pitchSensitivity),
    );
    const forward = { x: Math.sin(this.yaw), z: Math.cos(this.yaw) };
    const right = { x: -Math.cos(this.yaw), z: Math.sin(this.yaw) };
    const choice = pickMove(aiming, move);
    // The body eases toward its run direction along the shortest way round.
    const goal = this.yaw + choice.turn;
    const diff = Math.atan2(Math.sin(goal - this.bodyYaw), Math.cos(goal - this.bodyYaw));
    this.bodyYaw += diff * (1 - Math.exp(-BODY_TURN_RATE * Math.max(0, dt)));
    const clipSpeed = PLAYER_MOVE.clipSpeed[choice.clip] ?? 0;
    const speed = clipSpeed * Math.max(0, pace) * Math.max(0, dt);
    const step = {
      x: (forward.x * move.z + right.x * move.x) * speed,
      z: (forward.z * move.z + right.z * move.x) * speed,
    };
    const next = clampToArena({ x: this.position.x + step.x, z: this.position.z + step.z });
    this.position.x = next.x;
    this.position.z = next.z;
  }
}
