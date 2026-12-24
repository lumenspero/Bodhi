import * as THREE from 'three';
import type { BodhiArmRig } from '../actors/bodhi-arm-rig';
import { setDissolve } from '../fx/dissolve';
import { BODHI_COMBAT, ENCOUNTER, FACE_GUARD } from './config';
import type { Eye } from './director';
import { segmentCapsuleHit, segmentSphereHit, type ArrowHit } from './segment-hit';

interface EyeTarget {
  mesh: THREE.Mesh;
  /** The arm this palm eye sits on, or null for the face eye. */
  arm: number | null;
}

/** A part dissolving away, or growing back: its root and progress 0 (whole) to 1 (gone). */
interface Fade {
  root: THREE.Object3D;
  progress: number;
  /** The arm it is, if one, and seconds until it grows back. */
  arm: number | null;
  regrow: number;
}

/**
 * Bodhi's eyes as arrow targets (M5.3 / §4.4). A palm eye hit flashes it; `handHp` hits dissolve
 * that arm. A face eye hit flashes it; `bodhiHp` hits dissolve all of Bodhi. A destroyed arm's eye
 * is no longer a target; once Bodhi is gone, none is. `restore` brings everything back.
 *
 * While `guarded`, only the eyes in `open` can be hurt (EyeDirector decides which): an arrow at any
 * other stops there and does nothing. The hand in `shield` stops arrows too, unharmed. A destroyed arm grows back after `regrowSeconds`.
 */
export class BodhiTargets {
  private readonly eyes: EyeTarget[] = [];
  private readonly handHits: number[];
  private faceHits = 0;
  private readonly fades: Fade[] = [];
  private readonly centre = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly end = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly handListeners: Array<(arm: number) => void> = [];
  private readonly defeatListeners: Array<() => void> = [];
  private readonly hitListeners: Array<(arm: number | null) => void> = [];

  constructor(
    private readonly body: THREE.Object3D,
    private readonly rigs: readonly BodhiArmRig[],
    /** Flashes an eye by mesh name (EyeController.hit). */
    private readonly flash: (name: string) => void,
  ) {
    this.handHits = rigs.map(() => 0);
    body.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name.startsWith('eye_face')) {
        this.eyes.push({ mesh: obj, arm: null });
      }
    });
    for (const rig of rigs) {
      rig.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.name.startsWith(`eye_arm_${rig.arm}_`)) {
          this.eyes.push({ mesh: obj, arm: rig.arm });
        }
      });
    }
  }

  /** Hits left on each arm's palm eye (0 once its arm is destroyed). */
  get handHp(): number[] {
    return this.handHits.map((h) => Math.max(0, BODHI_COMBAT.handHp - h));
  }

  /** Face-eye hits left before Bodhi falls. */
  get bodhiHp(): number {
    return Math.max(0, BODHI_COMBAT.bodhiHp - this.faceHits);
  }

  /**
   * Endless: Bodhi's last face hit does not kill him (§4.3). He is `away` until `restore`: there is
   * nothing to hit, and his arms do nothing. How he goes and comes back is BodhiRevival's.
   */
  revives = false;
  /** How long a destroyed arm takes to grow back. */
  regrowSeconds: number = ENCOUNTER.regrowSeconds;
  away = false;

  /** How far an arm has dissolved, 0 to 1. */
  dissolved(arm: number): number {
    return this.fades.find((fade) => fade.arm === arm)?.progress ?? 0;
  }

  /** Whether the eyes are protected, and those that are not. */
  guarded = false;
  open: readonly Eye[] = [];
  /** The arm whose hand is at Bodhi's face, or on its way there or back; null if none. */
  shield: number | null = null;
  private readonly landedListeners: Array<(eye: Eye, destroyed: boolean) => void> = [];
  private readonly blockListeners: Array<(arm: number) => void> = [];
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();

  /** Called after a hit has counted: which eye, and whether it destroyed the hand (or felled Bodhi). */
  onLanded(listener: (eye: Eye, destroyed: boolean) => void): void {
    this.landedListeners.push(listener);
  }

  /** Called with the arm when its raised hand stops an arrow. */
  onBlocked(listener: (arm: number) => void): void {
    this.blockListeners.push(listener);
  }

  /** The mesh names of the eyes that can be hurt; undefined if they all can. */
  get openNames(): string[] | undefined {
    if (!this.guarded) return undefined;
    return this.eyes.filter((eye) => this.exposed(eye)).map((eye) => eye.mesh.name);
  }

  private exposed(eye: EyeTarget): boolean {
    return !this.guarded || this.open.includes(eye.arm ?? 'face');
  }

  /** Whether a line (world `origin`, unit `dir`) passes within `metres` of the face eye. */
  nearFace(origin: THREE.Vector3, dir: THREE.Vector3, metres: number): boolean {
    const face = this.eyes.find((eye) => eye.arm === null);
    if (!face || !this.live(face)) return false;
    const depth = this.offset.subVectors(this.centre, origin).dot(dir);
    return depth > 0 && this.offset.addScaledVector(dir, -depth).length() < metres;
  }

  /** Where an arrow's path this step meets the raised hand, or null. */
  private probeShield(from: THREE.Vector3, to: THREE.Vector3): ArrowHit | null {
    const arm = this.shield;
    const rig = arm === null ? undefined : this.rigs.find((r) => r.arm === arm);
    if (arm === null || !rig) return null;
    // Measured in the figure's own units, like the capsules (posed with the arm each frame).
    rig.refreshMeasure();
    const unit = rig.measureFrame ? rig.measureFrame.getWorldScale(this.scale).x : 1;
    rig.toMeasure(this.from.copy(from));
    rig.toMeasure(this.to.copy(to));
    // Wider only while the face is covered: a hand that has given way must not be in the way.
    const extra = this.open.includes('face') ? 0 : FACE_GUARD.shield / unit;
    let best: number | null = null;
    for (const { capsule } of rig.hand) {
      const reach = capsule.radius + extra;
      const t = segmentCapsuleHit(this.from, this.to, capsule.a, capsule.b, reach);
      if (t !== null && (best === null || t < best)) best = t;
    }
    if (best === null) return null;
    const apply = (): void => {
      for (const listener of this.blockListeners) listener(arm);
    };
    return { t: best, apply };
  }

  /** Whether an arm is still there to hurt anyone. */
  armAlive(arm: number): boolean {
    return !this.away && this.bodhiHp > 0 && (this.handHp[arm] ?? 0) > 0;
  }

  /** Called on every eye hit: with the arm for a palm eye, null for the face eye. */
  onHit(listener: (arm: number | null) => void): void {
    this.hitListeners.push(listener);
  }

  /** Called with the arm when a hand is destroyed. */
  onHandDestroyed(listener: (arm: number) => void): void {
    this.handListeners.push(listener);
  }

  /** Called when Bodhi's last face-eye hit lands. */
  onDefeated(listener: () => void): void {
    this.defeatListeners.push(listener);
  }

  /** What an arrow meets first this step (world `from` to `to`): a live eye, the raised hand, or null. */
  probeArrow(from: THREE.Vector3, to: THREE.Vector3): ArrowHit | null {
    let best: EyeTarget | null = null;
    let bestT = Infinity;
    for (const eye of this.eyes) {
      if (!this.live(eye)) continue;
      const t = segmentSphereHit(from, to, this.centre, this.radius(eye) + BODHI_COMBAT.eyeMargin);
      if (t !== null && t < bestT) {
        bestT = t;
        best = eye;
      }
    }
    const shield = this.probeShield(from, to);
    if (shield && shield.t <= bestT) return shield;
    if (!best) return null;
    const hit = best;
    // A protected eye stops the arrow, and that is all.
    return { t: bestT, apply: () => (this.exposed(hit) ? this.apply(hit) : undefined) };
  }

  /**
   * Distance along the reticle's ray (world `origin`, unit `dir`) to a live eye it covers or passes
   * near (BODHI_COMBAT.aimNear), or `max`: so arrows from the bow converge on the eye.
   */
  aimReach(origin: THREE.Vector3, dir: THREE.Vector3, max: number): number {
    this.end.copy(origin).addScaledVector(dir, max);
    let best = max;
    for (const eye of this.eyes) {
      if (!this.live(eye)) continue;
      const radius = this.radius(eye) + BODHI_COMBAT.eyeMargin;
      const t = segmentSphereHit(origin, this.end, this.centre, radius);
      if (t !== null) best = Math.min(best, t * max);
      const depth = this.offset.subVectors(this.centre, origin).dot(dir);
      if (depth > 0 && depth < best) {
        const off = this.offset.addScaledVector(dir, -depth).length();
        if (off < BODHI_COMBAT.aimNear) best = depth;
      }
    }
    return best;
  }

  /** Advances the dissolves, and grows destroyed arms back. */
  update(dt: number): void {
    if (this.away) return;
    const step = dt / BODHI_COMBAT.dissolveSeconds;
    for (const fade of [...this.fades]) {
      if (fade.arm !== null && this.bodhiHp > 0) fade.regrow -= dt;
      if (fade.regrow > 0) {
        if (fade.progress >= 1) continue;
        fade.progress = Math.min(1, fade.progress + step);
      } else {
        fade.progress = Math.max(0, fade.progress - step);
        if (fade.progress === 0 && fade.arm !== null) {
          this.handHits[fade.arm] = 0;
          this.fades.splice(this.fades.indexOf(fade), 1);
        }
      }
      setDissolve(fade.root, fade.progress);
    }
  }

  /** Brings Bodhi back whole: every hit cleared, every part undissolved. */
  restore(): void {
    this.away = false;
    this.handHits.fill(0);
    this.faceHits = 0;
    for (const fade of this.fades) setDissolve(fade.root, 0);
    this.fades.length = 0;
  }

  /** Whether an eye can be hit now, writing its world centre to `this.centre`. */
  private live(eye: EyeTarget): boolean {
    if (this.away || this.faceHits >= BODHI_COMBAT.bodhiHp) return false;
    if (eye.arm !== null && (this.handHits[eye.arm] ?? 0) >= BODHI_COMBAT.handHp) return false;
    eye.mesh.updateWorldMatrix(true, false);
    eye.mesh.getWorldPosition(this.centre);
    return true;
  }

  /** The eye is a flattened unit sphere: its widest world scale is its radius. */
  private radius(eye: EyeTarget): number {
    eye.mesh.getWorldScale(this.scale);
    return Math.max(this.scale.x, this.scale.y, this.scale.z);
  }

  private apply(eye: EyeTarget): void {
    this.flash(eye.mesh.name);
    for (const listener of this.hitListeners) listener(eye.arm);
    if (eye.arm === null) {
      this.faceHits += 1;
      const fell = this.faceHits >= BODHI_COMBAT.bodhiHp;
      if (fell) {
        this.fall();
      }
      this.landed('face', fell);
      return;
    }
    const arm = eye.arm;
    this.handHits[arm] = (this.handHits[arm] ?? 0) + 1;
    if (this.handHits[arm] === BODHI_COMBAT.handHp) {
      const rig = this.rigs.find((r) => r.arm === arm);
      if (rig) this.fade(rig.root, arm);
      for (const listener of this.handListeners) listener(arm);
    }
    this.landed(arm, this.handHits[arm] === BODHI_COMBAT.handHp);
  }

  /** Debug: Bodhi falls now, as from the last hit on his face eye. */
  defeat(): void {
    if (this.away || this.bodhiHp === 0) return;
    this.faceHits = BODHI_COMBAT.bodhiHp;
    this.fall();
    this.landed('face', true);
  }

  private fall(): void {
    if (this.revives) this.away = true;
    else {
      this.fade(this.body, null);
      for (const rig of this.rigs) this.fade(rig.root, null);
    }
    for (const listener of this.defeatListeners) listener();
  }

  private landed(eye: Eye, destroyed: boolean): void {
    for (const listener of this.landedListeners) listener(eye, destroyed);
  }

  /** Starts a part dissolving (once). An arm that falls with Bodhi does not grow back. */
  private fade(root: THREE.Object3D, arm: number | null): void {
    const known = this.fades.find((f) => f.root === root);
    const regrow = arm === null ? Infinity : this.regrowSeconds;
    if (known) Object.assign(known, { arm, regrow });
    else this.fades.push({ root, progress: 0, arm, regrow });
  }
}
