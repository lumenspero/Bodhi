import * as THREE from 'three';
import { ArmGrowth } from '../actors/arm-growth';
import type { BodhiArmRig } from '../actors/bodhi-arm-rig';
import { setDissolve } from '../fx/dissolve';
import { armGrowthAt, revivalAt, revivalTimes, type RevivalSettings } from '../fx/revival';
import { turnsAt, VortexEffect } from '../fx/vortex';
import { BODHI, REVIVAL, ROOM } from './config';
import type { Stage } from './stage';

export interface RevivalEvents {
  /** He has come apart: nothing of him shows until the burst. */
  gone?: () => void;
  /** The paint has cleared enough to see him again. */
  seen?: () => void;
  /** The paint has dried: the fight goes on. */
  done?: () => void;
}

/**
 * Bodhi's revival (Endless): he comes apart, the vortex winds up over his seat and bursts, and he is
 * there again, his arms growing out of the nexus. Moves the orb, the dissolve and the arms; what it
 * means for the fight is up to the events.
 *
 * It lies over the arms' own pose: each frame `undo` before they are posed, `update` after.
 */
export class BodhiRevival {
  readonly timing: RevivalSettings = { ...REVIVAL };
  readonly vortex: VortexEffect;
  private readonly show: (on: boolean) => void;
  private readonly growths: ArmGrowth[];
  private time: number | null = null;
  private readonly nexus = new THREE.Vector3();
  private readonly one = new THREE.Vector3();
  private readonly cover = new THREE.Vector3();
  private readonly centre = new THREE.Vector3();

  constructor(
    stage: Stage,
    private readonly body: THREE.Object3D,
    private readonly rigs: readonly BodhiArmRig[],
    private readonly events: RevivalEvents = {},
    /** How far an arm had already dissolved when he fell (0 to 1). */
    private readonly lost: (arm: number) => number = () => 0,
  ) {
    this.vortex = new VortexEffect(stage.camera);
    this.show = stage.addEffect(this.vortex);
    this.growths = rigs.map((rig) => new ArmGrowth(rig));
  }

  get running(): boolean {
    return this.time !== null;
  }

  /** He is still coming apart: what he was doing is held as it was. */
  get falling(): boolean {
    return this.time !== null && this.time < this.timing.fall;
  }

  begin(): void {
    this.time = 0;
  }

  /** Stops at once, leaving him whole (a new game, or back to the menu). */
  cancel(): void {
    if (this.time === null) return;
    this.time = null;
    this.settle();
  }

  /** Draws the effect with nothing in it, so that its shader compiles while the game loads. */
  warm(on: boolean): void {
    if (this.time === null) this.show(on);
  }

  /** Takes the growth off the arms, before they are posed. */
  undo(): void {
    for (const growth of this.growths) growth.undo();
  }

  /** After the arms are posed: lets `dt` seconds pass and shows that moment. */
  update(dt: number): void {
    const before = this.time;
    if (before === null) return;
    const now = before + dt;
    const { pause, seen, end } = revivalTimes(this.timing);
    const passed = (at: number): boolean => before < at && now >= at;
    if (now >= end) {
      this.time = null;
      this.settle();
    } else {
      this.time = now;
      this.pose(now);
    }
    if (passed(pause)) this.events.gone?.();
    if (passed(seen)) this.events.seen?.();
    if (passed(end)) this.events.done?.();
  }

  /** Shows the moment `t`. `extra` seconds turn the orb further without anything else changing. */
  pose(t: number, extra = 0): void {
    const { timing, growths, vortex } = this;
    const at = revivalTimes(timing);
    if (t >= at.end) {
      this.settle();
      return;
    }
    const now = revivalAt(t, timing);
    /** The orb's own time: from when it takes root. */
    const turning = Math.max(0, t - at.gather) + extra;
    this.nexus.set(0, 0, 0);
    for (const growth of growths) this.nexus.add(growth.nexus(this.one));
    this.nexus.divideScalar(Math.max(1, growths.length));
    setDissolve(this.body, now.dissolve);
    this.rigs.forEach((rig, i) => {
      // An arm that was already gone does not come back to fall with him.
      const gone = t < timing.fall ? this.lost(rig.arm) : 0;
      setDissolve(rig.root, Math.max(now.dissolve, gone));
      growths[i]?.apply(armGrowthAt(t, i, timing));
    });
    this.cover.set(BODHI.position.x, ROOM.floorY + timing.height, BODHI.position.z);
    this.centre.lerpVectors(this.nexus, this.cover, now.cover);
    vortex.pose({
      centre: this.centre,
      radius: now.size * timing.size,
      core: now.core,
      turns: turnsAt(turning, at.burst - at.gather, vortex.settings.windUp),
      seconds: turning,
      flown: now.flown,
      age: now.age,
      flood: now.flood,
      dry: now.dry,
      flash: now.flash,
    });
    this.show(now.size > 0);
  }

  /** Him whole, and no paint. */
  private settle(): void {
    this.show(false);
    this.undo();
    setDissolve(this.body, 0);
    this.rigs.forEach((rig, i) => {
      setDissolve(rig.root, 0);
      this.growths[i]?.apply(1);
    });
  }
}
