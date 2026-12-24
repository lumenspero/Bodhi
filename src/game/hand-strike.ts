import * as THREE from 'three';
import type { BodhiArmRig } from '../actors/bodhi-arm-rig';
import { segmentDistance } from '../actors/hand-capsules';
import { BRANCH, PLAYER_HIT } from './config';

/** Points checked along a hand's path since the last frame: at 40 m/s it moves 0.7 m a frame. */
const SWEEP = 4;

/**
 * Whether an arm's action (a slam or swipe) hits the player: its hand and forearm capsules, swept
 * from where they were last frame, against the player's capsule.
 */
export class HandStrike {
  private readonly before: Array<{ a: THREE.Vector3; b: THREE.Vector3 }> = [];
  private readonly feet = new THREE.Vector3();
  private readonly head = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();

  constructor(
    private readonly rig: BodhiArmRig,
    private readonly action: string,
    /** Seconds into the action after which touching the hand is harmless (a landed slam). */
    private readonly until = Infinity,
  ) {}

  /** Once a frame, after the arms are posed. `player` is the feet, in world space. */
  hits(player: THREE.Vector3): boolean {
    const { rig, before } = this;
    const t = rig.actionName === this.action ? rig.actionProgress : -1;
    if (t < 0 || t > this.until) {
      before.length = 0;
      return false;
    }
    // Measured in the figure's own units, like the capsules.
    rig.refreshMeasure();
    const unit = rig.measureFrame ? rig.measureFrame.getWorldScale(this.scale).x : 1;
    rig.toMeasure(this.feet.copy(player));
    rig.toMeasure(this.head.copy(player).setY(player.y + BRANCH.height));
    const capsules = rig.updateCapsules();
    // Which bones are checked can change as the arm reaches out: then this frame is not swept.
    const swept = before.length === capsules.length;
    let hit = false;
    capsules.forEach((capsule, i) => {
      const last = before[i];
      const reach = capsule.radius + PLAYER_HIT.radius / unit;
      for (let k = swept && last ? 1 : SWEEP; k <= SWEEP && !hit; k += 1) {
        this.a.copy(capsule.a as THREE.Vector3);
        this.b.copy(capsule.b as THREE.Vector3);
        if (swept && last) {
          this.a.lerpVectors(last.a, this.a, k / SWEEP);
          this.b.lerpVectors(last.b, this.b, k / SWEEP);
        }
        hit = segmentDistance(this.a, this.b, this.feet, this.head) < reach;
      }
    });
    before.length = capsules.length;
    capsules.forEach((capsule, i) => {
      const slot = (before[i] ??= { a: new THREE.Vector3(), b: new THREE.Vector3() });
      slot.a.copy(capsule.a as THREE.Vector3);
      slot.b.copy(capsule.b as THREE.Vector3);
    });
    return hit;
  }
}
