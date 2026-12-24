import * as THREE from 'three';

/** A fast, uneven tremble from -1 to 1. Different phases do not shake in step. */
export function tremble(seconds: number, phase: number): number {
  const turn = Math.PI * 2 * seconds;
  return 0.6 * Math.sin(turn * 11 + phase) + 0.4 * Math.sin(turn * 17.3 + phase * 1.7);
}

export interface ShudderBone {
  bone: THREE.Object3D;
  /** Largest turn, in radians. */
  angle: number;
}

/**
 * A shudder laid over whatever pose the bones are in, so it needs no clip and works in the middle
 * of any motion. Call `undo` before the pose is next worked out, and `apply` after: the bones are
 * put back exactly, so nothing builds up.
 */
export class Shudder {
  private readonly rest: THREE.Quaternion[];
  private readonly turn = new THREE.Quaternion();
  private applied = false;

  constructor(
    private readonly bones: readonly ShudderBone[],
    private readonly phase = 0,
  ) {
    this.rest = bones.map(() => new THREE.Quaternion());
  }

  /** Takes the shudder off. True if there was one. */
  undo(): boolean {
    if (!this.applied) return false;
    this.bones.forEach(({ bone }, i) => {
      const rest = this.rest[i];
      if (rest) bone.quaternion.copy(rest);
    });
    this.applied = false;
    return true;
  }

  /** Turns each bone a little from its pose: `amount` 0 to 1, `seconds` the shudder's clock. */
  apply(amount: number, seconds: number): void {
    if (amount <= 0 || this.applied) return;
    this.bones.forEach(({ bone, angle }, i) => {
      this.rest[i]?.copy(bone.quaternion);
      // Bones run along their own y, so turning about x and z shakes them sideways.
      const phase = this.phase + i * 0.9;
      const half = (angle * amount) / 2;
      this.turn
        .set(tremble(seconds, phase) * half, 0, tremble(seconds, phase + 2.4) * half, 1)
        .normalize();
      bone.quaternion.multiply(this.turn);
    });
    this.applied = true;
  }
}
