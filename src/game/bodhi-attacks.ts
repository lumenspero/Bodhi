import * as THREE from 'three';
import type { BodhiArmRig } from '../actors/bodhi-arm-rig';
import type { BodhiArms } from '../actors/bodhi-arms';
import { BodhiLaser } from '../actors/bodhi-laser';
import { BodhiThrow } from '../actors/bodhi-throw';
import { LaserFx } from '../fx/laser-fx';
import { SludgeField } from '../fx/sludge-fx';
import { warmUp } from '../fx/warm-up';
import { PLAYER_HIT, SLAM_SPAWN } from './config';
import type { Killer } from './encounter';
import { HandStrike } from './hand-strike';

/**
 * Bodhi's composite attacks in the game: the laser (arm 2) and the grab and throw (arms 1 and 3),
 * with their effects. The game world is in metres, so the drivers run at 1 metre per unit; they turn
 * world points into each arm's own frame themselves.
 *
 * Creating this registers the `laser` and `throw` actions on their rigs, so build it before listing
 * the rigs' actions. Call `update` in place of `arms.update` each fixed step.
 *
 * `strike` and `slowAt` report what the attacks do to the player; the game rules act on them.
 */
/**
 * Called when a slamming hand lifts off after landing (SLAM_SPAWN.liftOff): the arm, where the
 * palm's centre met the floor, and a live ceiling: how high above the floor something rising from
 * that spot may reach now without touching the hand (Infinity once the slam is over).
 */
export type SlamLiftListener = (arm: number, point: THREE.Vector3, ceiling: () => number) => void;

/** Per arm: when its slam meets the floor (seconds into the clip), and the palm bone. */
interface SlamWatch {
  rig: BodhiArmRig;
  contactSeconds: number;
  palm: THREE.Object3D;
  palmLength: number;
  last: number;
  /** Where the hand landed, waiting for it to lift off. */
  landed: THREE.Vector3 | null;
  /** The hand's lowest skin at the contact (world height). */
  restLow: number;
}

export class BodhiAttacks {
  readonly laser: BodhiLaser | null;
  readonly throwers: BodhiThrow[] = [];
  private readonly laserFx: LaserFx | null;
  private readonly sludge: SludgeField;
  private readonly slams: SlamWatch[] = [];
  private readonly slamListeners: SlamLiftListener[] = [];
  private readonly probe = new THREE.Vector3();
  private readonly contact = new THREE.Vector3();
  private readonly strikes: Array<{ arm: number; killer: Killer; watch: HandStrike }> = [];
  /** The attack that hit the player this frame, and its arm; null if none did. */
  strike: { arm: number; killer: Killer } | null = null;

  constructor(
    scene: THREE.Scene,
    rigs: readonly BodhiArmRig[],
    private readonly floorY: number,
  ) {
    // The slam's floor contact: contact_frame in the manifest (Blender frame F plays at F / fps).
    for (const rig of rigs) {
      if (rig.manifest.clips['swipe'])
        this.strikes.push({
          arm: rig.arm,
          killer: 'swipe',
          watch: new HandStrike(rig, 'swipe'),
        });
      const clip = rig.manifest.clips['slam'];
      const palmIndex = rig.manifest.hand.findIndex((h) => h.tag === 'palm');
      const palm = rig.hand[palmIndex];
      if (!clip?.contact_frame || !palm) continue;
      const contactSeconds = clip.contact_frame / (clip.fps ?? rig.manifest.fps);
      this.strikes.push({
        arm: rig.arm,
        killer: 'slam',
        watch: new HandStrike(rig, 'slam', contactSeconds + PLAYER_HIT.slamAfter),
      });
      this.slams.push({
        rig,
        contactSeconds,
        palm: palm.bone,
        palmLength: palm.length,
        last: -1,
        landed: null,
        restLow: 0,
      });
    }
    const laserRig = rigs[2];
    this.laser = laserRig ? BodhiLaser.fromRig(laserRig, floorY, 1) : null;
    this.laserFx = this.laser ? new LaserFx(1) : null;
    if (this.laserFx) scene.add(this.laserFx.group);

    this.sludge = new SludgeField(floorY, 1);
    scene.add(this.sludge.group);
    const centre = (laserRig?.manifest['laser'] as { centre?: [number, number] } | undefined)
      ?.centre ?? [0, 0];
    for (const k of [1, 3]) {
      const rig = rigs[k];
      if (!rig) continue;
      const thrower = BodhiThrow.fromRig(rig, centre, floorY, 1);
      if (!thrower) continue;
      const material = armMaterial(rig.root);
      if (material) this.sludge.addThrower(thrower, material);
      this.throwers.push(thrower);
    }
    // The effects are hidden until an attack uses them, so prepare them now.
    warmUp(scene, [
      ...(this.laserFx ? [this.laserFx.group.clone()] : []),
      ...this.sludge.warmUpObjects(),
    ]);
  }

  /** Calls `listener` after each slam, as the hand lifts off where it landed. */
  onSlamLift(listener: SlamLiftListener): void {
    this.slamListeners.push(listener);
  }

  /** Drops a thrown ball, the sludge and any slam being watched (a new game). */
  clear(): void {
    for (const thrower of this.throwers) thrower.ball.state = 'none';
    this.sludge.clear();
    for (const w of this.slams) {
      w.landed = null;
      w.last = -1;
    }
    this.strike = null;
  }

  /** Lets go of what the arms were doing (Bodhi is gone): a slam raises nothing, a held ball is lost. */
  drop(): void {
    for (const { ball } of this.throwers) if (ball.state === 'held') ball.state = 'none';
    for (const w of this.slams) {
      w.landed = null;
      w.last = -1;
    }
  }

  /** Movement factor at a floor point from sludge: 1 free, lower when slowed. */
  slowAt(point: THREE.Vector3): number {
    return this.sludge.slowAt(point);
  }

  /** Throwing arm on the player's side of Bodhi: arm 1 on his right, arm 3 on his left. */
  throwArmFor(player: THREE.Vector3, bodhi: THREE.Vector3): number {
    return player.x - bodhi.x < 0 ? 1 : 3;
  }

  /** Debug timing: milliseconds outside the arms (laser, throw, sludge), summed until cleared. */
  readonly profile = { attacks: 0 };

  /**
   * One frame: aim, pose the arms, then launch, fly and land. `player` is the feet (world). `pace`
   * is how fast Bodhi's own time runs (0 while a bell has him stunned): his arms and attacks stop
   * where they are and the laser's beam cuts out, but a hand
   * guarding his face drops away, and a ball already thrown and the sludge carry on.
   */
  update(dt: number, arms: BodhiArms, player: THREE.Vector3, pace = 1): void {
    const t0 = performance.now();
    const own = dt * pace;
    this.laser?.update(own, player);
    if (this.laser && pace < 1) this.laser.beam = 0;
    for (const thrower of this.throwers) thrower.update(own, player);
    const t1 = performance.now();
    arms.update(own, dt);
    const t2 = performance.now();
    this.watchSlams();
    for (const thrower of this.throwers) thrower.afterPose(dt, player);
    this.sludge.update(dt, this.throwers);
    if (this.laser && this.laserFx) {
      this.laser.afterPose(player);
      this.laserFx.update(dt, this.laser);
    }
    this.strike = pace > 0 ? this.findStrike(player) : null; // a stunned hand hurts no one
    this.profile.attacks += t1 - t0 + (performance.now() - t2);
  }

  private findStrike(player: THREE.Vector3): BodhiAttacks['strike'] {
    let found: BodhiAttacks['strike'] = this.laser?.hitting ? { arm: 2, killer: 'laser' } : null;
    // Every watch runs, hit or not: each follows its hand from frame to frame.
    for (const { arm, killer, watch } of this.strikes) {
      if (watch.hits(player)) found ??= { arm, killer };
    }
    return found;
  }

  /**
   * Notes where each slam lands (at its floor contact), then fires the listeners as the hand lifts
   * off (SLAM_SPAWN.liftOff above its rest), or when the slam ends, whichever is first.
   */
  private watchSlams(): void {
    for (const w of this.slams) {
      const t = w.rig.actionName === 'slam' ? w.rig.actionProgress : -1;
      if (t >= 0 && w.last < w.contactSeconds && t >= w.contactSeconds) {
        // The palm's centre (half way along the palm bone), set on the floor.
        w.palm.updateWorldMatrix(true, false);
        this.contact.set(0, w.palmLength / 2, 0);
        w.palm.localToWorld(this.contact).setY(this.floorY);
        w.landed = this.contact.clone();
        w.restLow = this.handLow(w.rig);
      }
      w.last = t;
      if (!w.landed) continue;
      // The rest is the lowest the hand gets after contact (it settles after a small rebound).
      const low = t < 0 ? Infinity : this.handLow(w.rig);
      w.restLow = Math.min(w.restLow, low);
      if (low - w.restLow >= SLAM_SPAWN.liftOff) {
        const rig = w.rig;
        const ceiling = (): number =>
          rig.actionName === 'slam'
            ? this.handLow(rig) - this.floorY - SLAM_SPAWN.handMargin
            : Infinity;
        for (const listener of this.slamListeners) listener(rig.arm, w.landed, ceiling);
        w.landed = null;
      }
    }
  }

  /** World height of the lowest point of a hand's skin (its capsules, at the rig's scale). */
  private handLow(rig: BodhiArmRig): number {
    const scale = rig.root.getWorldScale(this.probe).x;
    let low = Infinity;
    for (const h of rig.hand) {
      h.bone.updateWorldMatrix(true, false);
      const r = h.capsule.radius * scale;
      low = Math.min(low, h.bone.getWorldPosition(this.probe).y - r);
      this.probe.set(0, h.length, 0);
      low = Math.min(low, h.bone.localToWorld(this.probe).y - r);
    }
    return low;
  }
}

/** The arm's own (spectral) material, not an eye's: the ball and sludge share its look. */
function armMaterial(root: THREE.Object3D): THREE.Material | null {
  let found: THREE.Material | null = null;
  root.traverse((obj) => {
    if (found || !(obj instanceof THREE.Mesh) || obj.name.startsWith('eye_')) return;
    const material = obj.material as THREE.Material | THREE.Material[];
    found = Array.isArray(material) ? (material[0] ?? null) : material;
  });
  return found;
}
