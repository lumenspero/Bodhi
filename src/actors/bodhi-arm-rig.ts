import * as THREE from 'three';
import { assetUrl } from '../core/asset-url';
import { loadGltf } from '../core/assets';
import { applyEyeMaterial, eyeUniformsOf } from '../fx/eye-material';
import { applySpectralArms, type NexusClip } from '../fx/spectral-arm';
import type { ArmWeights } from './arm-idle';
import type { Capsule, CapsuleList } from './hand-capsules';

/**
 * One of Bodhi's long arms at runtime (M3.3): the rigged, skinned arm exported by
 * tools/blender/export_arm_clips.py, with its clips blended by weight.
 *
 * - Idle: idle_passive, idle_mid and idle_dynamic play together, in phase. The scheduler's weights
 *   blend mid and dynamic over passive, as the Blender loop did.
 * - Yield: after the clips are applied, the sway bones are turned back toward the rest-spread pose
 *   (idle_hold) by the yield scale. Fingers are never scaled.
 * - Actions: every clip the manifest marks as not looping (the slam now; attacks as they are added)
 *   plays once over the idle. If the manifest has a `<clip>_nexus_limit` curve, the arm feeds out of
 *   the nexus by it.
 * - Nexus: the arm shader discards everything at or beyond the nexus limit (rules doc section 8).
 */

export interface ArmManifest {
  arm: number;
  fps: number;
  loop_frames: number;
  /** fps: keys a second of a clip baked denser than the idle (the attacks: 120); else the manifest's fps. */
  clips: Record<
    string,
    {
      frames: number;
      loop: boolean;
      fps?: number;
      contact_frame?: number;
      /** Set on the clips of a composite action (the laser): played by its driver, not as an action. */
      part?: string;
    }
  >;
  nexus_limit: number;
  slam_nexus_limit: number[];
  /** Per-frame nexus curves for other actions, as `<clip>_nexus_limit`. */
  [key: string]: unknown;
  sway_bones: string[];
  spread: { bone: string; axis: string | null; deg: number };
  hand: Array<{
    bone: string;
    node: string;
    tag: string;
    length: number;
    radius: number;
  }>;
  /** Every bone of the chain from the root to the palm, with its radius and arm_s at its head. */
  body?: Array<{
    bone: string;
    node: string;
    length: number;
    radius: number;
    s_head: number;
  }>;
  mesh: string;
}

/**
 * A composite action (the laser): it plays its own clips on the rig's mixer and gives the nexus limit;
 * the rig runs it like a clip action (fade in over the hold pose, fade out, the yield's look-ahead).
 */
export interface ActionDriver {
  readonly name: string;
  /** Seconds. */
  readonly duration: number;
  /** Seconds in when the arm has done its work and starts back to rest. */
  readonly returnsAt?: number;
  /** The action starts (time 0). */
  start(): void;
  /**
   * Sets the driver's clips for `t` seconds in at overall weight `weight` (0 to 1, the fade over the
   * hold pose). Called before the mixer updates. Returns the nexus limit for that moment.
   */
  apply(t: number, weight: number): number;
  /** The action ends or is cut: stop its clips. */
  stop(): void;
  /** If it can be kept going: whether it is. */
  hold?: boolean;
}

export const IDLE_CLIPS = ['idle_passive', 'idle_mid', 'idle_dynamic'] as const;
/** Action crossfade in and out, in seconds. */
const ACTION_FADE_IN = 0.25;
/**
 * Reactions (being hit, blocking an arrow) start at once from wherever the arm is: no prepare, and a
 * quick blend in, in seconds, so the first move is not swallowed by the usual fade.
 */
export const REACTIONS: ReadonlyMap<string, number> = new Map([
  ['hurt', 0.06],
  ['block', 0.18],
]);
const ACTION_FADE_OUT = 0.35;
/** Seconds after a clip's contact frame that the arm starts back; and, for a clip without one, how far in. */
const RETURN_AFTER_CONTACT = 0.1;
const RETURN_SHARE: ReadonlyMap<string, number> = new Map([
  ['swipe', 0.6],
  ['hurt', 0.35],
]);

/** A short hash of a text (djb2, base 36): a cache key for files exported together. */
export function textHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function armUrls(arm: number, baseUrl = '/models/'): { glb: string; manifest: string } {
  return {
    glb: `${baseUrl}bodhi_arm_${arm}_rig.glb`,
    manifest: `${baseUrl}bodhi_arm_${arm}_rig.json`,
  };
}

/**
 * Nexus limit at a time into an action, from its per-frame curve. curve[0] is Blender frame 1, which the
 * glTF exporter times at 1 / fps (frame F at F / fps), so the curve is read one frame earlier than the
 * time alone suggests.
 */
export function slamNexusAt(
  curve: readonly number[],
  fps: number,
  seconds: number,
  rest: number,
): number {
  if (curve.length === 0) return rest;
  const f = Math.max(0, seconds * fps - 1);
  const i = Math.floor(f);
  const a = curve[Math.min(i, curve.length - 1)] ?? rest;
  const b = curve[Math.min(i + 1, curve.length - 1)] ?? a;
  return a + (b - a) * (f - i);
}

function smooth01(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

interface HandBone {
  bone: THREE.Object3D;
  length: number;
  capsule: Capsule;
}

interface BodyBone extends HandBone {
  /** arm_s at the bone's head: it is past the nexus by (nexus limit - sHead). */
  sHead: number;
}

/**
 * Arm bones are checked only this far (scene units, along the arm) past the nexus. All five arms leave
 * Bodhi's back from the same point, so near it they always touch; that stretch is not checked.
 */
/**
 * The palm eye's squint while the arm plays `hurt`: the lid closes to `1 - depth` open within
 * `closeSeconds` of the hit, and reopens over `reopenSeconds` from `reopenFrom` seconds in.
 */
export const HURT_SQUINT = { depth: 0.6, closeSeconds: 0.08, reopenFrom: 0.9, reopenSeconds: 0.5 };

/** How open the palm eye is `t` seconds into `hurt` (1 open). */
export function hurtLid(t: number): number {
  const s = (u: number): number => {
    const c = Math.min(1, Math.max(0, u));
    return c * c * (3 - 2 * c);
  };
  const shut =
    s(t / HURT_SQUINT.closeSeconds) *
    (1 - s((t - HURT_SQUINT.reopenFrom) / HURT_SQUINT.reopenSeconds));
  return 1 - HURT_SQUINT.depth * shut;
}

export const BODY_CHECK_FROM_NEXUS = { value: 0.35, action: 0.6 };

export class BodhiArmRig {
  readonly root: THREE.Object3D;
  readonly mixer: THREE.AnimationMixer;
  readonly nexus: NexusClip;
  readonly hand: HandBone[];
  /** The arm's chain (root to palm) as capsules; a bone counts only once it is clear of the nexus. */
  readonly body: BodyBone[];
  readonly clipNames: string[];
  private readonly idle: THREE.AnimationAction[];
  /** The rest-spread pose as a clip: the base under an action, in place of the idle. */
  private readonly holdAction: THREE.AnimationAction | null;
  /** One-shot clips (not looping in the manifest): the slam, and attacks as they are added. */
  private readonly actions = new Map<string, THREE.AnimationAction>();
  /** The action playing now, or null. */
  private current: THREE.AnimationAction | null = null;
  /** Composite actions (the laser), by name, and the one playing now. */
  private readonly drivers = new Map<string, ActionDriver>();
  private driver: ActionDriver | null = null;
  /** The driver's time for the next apply() (the present, or a look-ahead in evalAt()). */
  private driverT = 0;
  private driverNexus = 0;
  private readonly sway: Array<{
    bone: THREE.Object3D;
    hold: THREE.Quaternion;
    anim: THREE.Quaternion;
  }>;
  private actionTime = -1;
  private actionWeight = 0;
  private soloAction: THREE.AnimationAction | null = null;
  private readonly clips: Map<string, THREE.AnimationClip>;

  private constructor(
    readonly arm: number,
    readonly manifest: ArmManifest,
    gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] },
  ) {
    this.root = gltf.scene;
    this.root.name = `arm_${arm}`;
    this.nexus = { limit: { value: manifest.nexus_limit } };
    applySpectralArms(this.root, undefined, this.nexus);
    this.root.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) {
        // The rest-pose bounds do not cover the slam, so never cull the arm.
        obj.frustumCulled = false;
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    this.mixer = new THREE.AnimationMixer(this.root);
    const clips = new Map(gltf.animations.map((c) => [c.name, c]));
    this.clips = clips;
    this.clipNames = [...clips.keys()].sort();
    this.idle = IDLE_CLIPS.map((name) => {
      const clip = clips.get(name);
      if (!clip) throw new Error(`arm ${arm}: missing clip ${name}`);
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.play();
      return action;
    });
    for (const [name, info] of Object.entries(manifest.clips)) {
      const clip = clips.get(name);
      if (info.loop || !clip || info.part) continue;
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      this.actions.set(name, action);
    }

    // Hold pose: the first key of each sway bone's quaternion track in idle_hold.
    const hold = clips.get('idle_hold');
    this.holdAction = hold ? this.mixer.clipAction(hold) : null;
    this.holdAction?.setLoop(THREE.LoopRepeat, Infinity);
    this.holdAction?.play();
    this.holdAction?.setEffectiveWeight(0);
    this.sway = manifest.sway_bones.map((name) => {
      const bone = this.root.getObjectByName(name);
      if (!bone) throw new Error(`arm ${arm}: no sway bone ${name}`);
      const track = hold?.tracks.find((t) => t.name === `${name}.quaternion`);
      const v = track?.values;
      const q =
        v && v.length >= 4 ? new THREE.Quaternion(v[0], v[1], v[2], v[3]) : bone.quaternion.clone();
      return { bone, hold: q, anim: bone.quaternion.clone() };
    });

    this.hand = manifest.hand.map((h) => {
      const bone = this.root.getObjectByName(h.node);
      if (!bone) throw new Error(`arm ${arm}: no hand bone ${h.node}`);
      return {
        bone,
        length: h.length,
        capsule: {
          a: new THREE.Vector3(),
          b: new THREE.Vector3(),
          radius: h.radius,
        },
      };
    });
    this.body = (manifest.body ?? []).flatMap((b) => {
      const bone = this.root.getObjectByName(b.node);
      if (!bone) return [];
      return [
        {
          bone,
          length: b.length,
          sHead: b.s_head,
          capsule: {
            a: new THREE.Vector3(),
            b: new THREE.Vector3(),
            radius: b.radius,
          },
        },
      ];
    });
    this.setIdleWeights({ mid: 0, dynamic: 0 });
  }

  static async load(arm: number, baseUrl = '/models/'): Promise<BodhiArmRig> {
    const urls = armUrls(arm, baseUrl);
    // The manifest is always fetched fresh; the model is keyed by the manifest's hash, so a re-export
    // (which rewrites both) is never shown from a stale browser cache, while an unchanged model still caches.
    const res = await fetch(assetUrl(urls.manifest), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${urls.manifest}: ${res.status}`);
    const text = await res.text();
    const manifest = JSON.parse(text) as ArmManifest;
    const gltf = await loadGltf(`${urls.glb}?v=${textHash(text)}`);
    const rig = new BodhiArmRig(arm, manifest, gltf);
    rig.setUpEyes();
    return rig;
  }

  /**
   * The palm eye ships inside the rig, parented to the palm bone (tools/attach_palm_eyes.mjs), so it
   * rides the palm. It gets the eye material here, at rest, before the mixer first runs.
   */
  /** The palm eye(s), for the squint. */
  private readonly palmEyes: THREE.Mesh[] = [];

  private setUpEyes(): void {
    let count = 0;
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name.startsWith(`eye_arm_${this.arm}_`)) {
        count += 1;
        this.palmEyes.push(obj);
      }
    });
    if (count === 0) {
      console.warn(
        `arm ${this.arm}: no palm eye in the rig; run tools/attach_palm_eyes.mjs ${this.arm}`,
      );
      return;
    }
    // The eye's slit runs along the middle finger, found among the arm's points. Only the arm drawn
    // at rest counts: the hidden length past the nexus (into the torso and seat) would otherwise be
    // taken for the forearm's far end and turn the search the wrong way.
    this.root.updateMatrixWorld(true);
    const points: THREE.Vector3[] = [];
    const limit = this.nexus.limit.value;
    // The mesh is quantized: its raw positions are scaled back by the skin's bind matrices, not
    // the node, so each point goes through the skeleton (at rest here) to land in place.
    this.root.traverse((obj) => {
      if (!(obj instanceof THREE.SkinnedMesh) || obj.name.startsWith('eye_')) return;
      const position = obj.geometry.getAttribute('position');
      const armS = obj.geometry.getAttribute('_arm_s');
      if (!position || !armS) return;
      for (let i = 0; i < position.count; i += 1) {
        if (armS.getX(i) >= limit) continue;
        const point = new THREE.Vector3().fromBufferAttribute(position, i);
        points.push(obj.applyBoneTransform(i, point).applyMatrix4(obj.matrixWorld));
      }
    });
    applyEyeMaterial(this.root, undefined, points.length > 0 ? points : undefined);
  }

  /** Names of this arm's one-shot actions (the slam, and attacks as they are added). */
  get actionNames(): string[] {
    return [...this.actions.keys(), ...this.drivers.keys()].sort();
  }

  /** A clip of this arm by name (for a driver to play). */
  clip(name: string): THREE.AnimationClip | undefined {
    return this.clips.get(name);
  }

  /** Registers a composite action (the laser); it then plays like any action. */
  addDriver(driver: ActionDriver): void {
    this.drivers.set(driver.name, driver);
  }

  /** Keeps a composite action going (a raised hand), or lets it finish. */
  setHold(name: string, on: boolean): void {
    const driver = this.drivers.get(name);
    if (driver?.hold !== undefined && driver.hold !== on) driver.hold = on;
  }

  /** Duration of the action playing now (clip or driver), or 0. */
  private get activeDuration(): number {
    if (this.driver) return this.driver.duration;
    return this.current?.getClip().duration ?? 0;
  }

  /** True while an action plays (named slamming for the slam, the only action so far). */
  get acting(): boolean {
    return this.actionTime >= 0;
  }

  get slamming(): boolean {
    return this.acting;
  }

  /** The action playing now, or null. */
  get actionName(): string | null {
    if (!this.acting) return null;
    return this.driver?.name ?? this.current?.getClip().name ?? null;
  }

  /** Whether an action has done its work and the arm is on its way back to rest. */
  get returning(): boolean {
    if (!this.acting) return false;
    if (this.driver) return this.actionTime >= (this.driver.returnsAt ?? this.driver.duration);
    const clip = this.current?.getClip();
    if (!clip) return false;
    const { contact_frame: contact, fps } = this.manifest.clips[clip.name] ?? {};
    const turn = contact
      ? contact / (fps ?? this.manifest.fps) + RETURN_AFTER_CONTACT
      : clip.duration * (RETURN_SHARE.get(clip.name) ?? 1);
    return this.actionTime >= turn;
  }

  /** Seconds into the action, or -1. */
  get actionProgress(): number {
    return this.actionTime;
  }

  /**
   * Mid and dynamic weights over passive. While an action plays, the base under it is the hold pose
   * instead (the pose the action starts from and was checked against). Ignored while a solo clip plays.
   */
  setIdleWeights(w: ArmWeights): void {
    this.lastWeights = w;
    if (this.soloAction) return;
    this.applyWeights(w, this.acting, this.actionWeight);
  }

  private lastWeights: ArmWeights = { mid: 0, dynamic: 0 };

  /**
   * How much of the rest-spread pose (idle_hold) is blended under the idle, 0 to 1. Raised while the arm
   * prepares for an action and lowered while it settles afterwards, so the idle (fingers included)
   * crossfades to and from the pose the action starts and ends on, instead of switching.
   */
  holdBlend = 0;

  private applyWeights(w: ArmWeights, acting: boolean, actionWeight: number): void {
    if (acting) {
      for (const a of this.idle) a.setEffectiveWeight(0);
      this.holdAction?.setEffectiveWeight(1 - actionWeight);
      this.current?.setEffectiveWeight(actionWeight);
      if (this.driver) this.driverNexus = this.driver.apply(this.driverT, actionWeight);
      return;
    }
    const hold = Math.max(0, Math.min(1, this.holdBlend));
    this.holdAction?.setEffectiveWeight(hold);
    this.current?.setEffectiveWeight(0);
    const mid = Math.max(0, Math.min(1, w.mid));
    const dynamic = Math.max(0, Math.min(1 - mid, w.dynamic));
    const [passive, midA, dynA] = this.idle;
    passive?.setEffectiveWeight((1 - hold) * (1 - mid - dynamic));
    midA?.setEffectiveWeight((1 - hold) * mid);
    dynA?.setEffectiveWeight((1 - hold) * dynamic);
  }

  private static fade(t: number, duration: number, fadeIn = ACTION_FADE_IN): number {
    return Math.min(smooth01(t / fadeIn), smooth01((duration - t) / ACTION_FADE_OUT));
  }

  /** Length of an action clip in seconds (0 if the arm has none by that name). */
  actionDuration(name: string): number {
    return this.drivers.get(name)?.duration ?? this.actions.get(name)?.getClip().duration ?? 0;
  }

  /** Seconds left in the action, or 0. */
  get actionRemaining(): number {
    return this.acting ? Math.max(0, this.activeDuration - this.actionTime) : 0;
  }

  /** The present clip times, saved by the first evalAt() of a plan and put back by restore(). */
  private savedTimes: number[] | null = null;

  /**
   * Look-ahead for the yield planner: poses the clips as they will be `dt` seconds from now, with idle
   * weights `w`, ready for pose(). Call restore() afterwards. A solo arm keeps its current pose.
   */
  evalAt(dt: number, w: ArmWeights): void {
    if (this.soloAction) return;
    const all = [...this.idle, this.holdAction, this.current];
    this.savedTimes ??= all.map((a) => a?.time ?? 0);
    const present = this.savedTimes;
    this.idle.forEach((a, i) => {
      const d = a.getClip().duration;
      a.time = ((((present[i] ?? 0) + dt) % d) + d) % d;
    });
    let acting = false;
    let weight = 0;
    if (this.acting && (this.current || this.driver)) {
      const t = this.actionTime + dt;
      const dur = this.activeDuration;
      if (t < dur) {
        acting = true;
        weight = BodhiArmRig.fade(Math.max(0, t), dur, REACTIONS.get(this.actionName ?? ''));
        if (this.current) this.current.time = Math.max(0, t);
        this.driverT = Math.max(0, t);
      }
    }
    this.applyWeights(w, acting, weight);
    this.mixer.update(0);
    for (const s of this.sway) s.anim.copy(s.bone.quaternion);
    this.updateAboveSway();
  }

  /** Puts the clips back at the present after evalAt(). */
  restore(): void {
    if (this.soloAction || !this.savedTimes) return;
    const all = [...this.idle, this.holdAction, this.current];
    const saved = this.savedTimes;
    all.forEach((a, i) => {
      if (a) a.time = saved[i] ?? a.time;
    });
    this.savedTimes = null;
    this.driverT = Math.max(0, this.actionTime);
    this.applyWeights(this.lastWeights, this.acting, this.actionWeight);
    this.mixer.update(0);
    for (const s of this.sway) s.anim.copy(s.bone.quaternion);
    this.updateAboveSway();
  }

  /** Starts an action over the idle. False if the arm has no such action, or one is already playing. */
  startAction(name: string): boolean {
    const driver = this.drivers.get(name);
    if (driver) {
      if (this.acting || this.soloAction) return false;
      driver.start();
      this.driver = driver;
      this.driverT = 0;
      this.actionTime = 0;
      return true;
    }
    const action = this.actions.get(name);
    if (!action || this.acting || this.soloAction) return false;
    action.reset();
    action.setEffectiveWeight(0);
    action.play();
    this.current = action;
    this.actionTime = 0;
    return true;
  }

  /** Starts the slam. */
  startSlam(): boolean {
    return this.startAction('slam');
  }

  /**
   * Plays one clip alone at full weight (the clip viewer), or null to go back to the blended idle.
   * Actions play once and hold their last frame; idle clips loop. The schedule and the yield leave a
   * solo arm alone.
   */
  solo(name: string | null): void {
    this.soloAction?.stop();
    this.soloAction = null;
    if (this.driver) {
      this.driver.stop();
      this.driver = null;
      this.actionTime = -1;
      this.actionWeight = 0;
    }
    if (this.current) {
      this.current.stop();
      this.current = null;
      this.actionTime = -1;
      this.actionWeight = 0;
    }
    if (!name) {
      for (const a of this.idle) {
        a.reset();
        a.play();
      }
      return;
    }
    const clip = this.clips.get(name);
    if (!clip) return;
    for (const a of this.idle) a.stop();
    this.holdAction?.setEffectiveWeight(0);
    const action = this.mixer.clipAction(clip);
    const once = this.actions.has(name);
    action.reset();
    action.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    action.clampWhenFinished = once;
    action.setEffectiveWeight(1);
    action.play();
    this.soloAction = action;
  }

  get soloName(): string | null {
    return this.soloAction?.getClip().name ?? null;
  }

  /** The action's nexus curve from the manifest (`<clip>_nexus_limit`), or none. */
  private nexusCurve(name: string): readonly number[] {
    const v = this.manifest[`${name}_nexus_limit`];
    return Array.isArray(v) ? (v as number[]) : [];
  }

  /**
   * Advances the clips, any action and the nexus limit, and records the animated sway pose. The yield is
   * applied afterwards with pose(). Returns the name of an action that finished this frame, or null.
   */
  update(dt: number): string | null {
    let finished: string | null = null;
    if (this.acting && this.driver) {
      this.actionTime += dt;
      const dur = this.driver.duration;
      this.actionWeight = BodhiArmRig.fade(this.actionTime, dur, REACTIONS.get(this.driver.name));
      this.driverT = this.actionTime;
      this.holdAction?.setEffectiveWeight(1 - this.actionWeight);
      this.driverNexus = this.driver.apply(this.actionTime, this.actionWeight);
      if (this.actionTime >= dur) {
        finished = this.driver.name;
        this.driver.stop();
        this.driver = null;
        this.actionTime = -1;
        this.actionWeight = 0;
      }
    } else if (this.acting && this.current) {
      this.actionTime += dt;
      const clip = this.current.getClip();
      const dur = clip.duration;
      this.actionWeight = BodhiArmRig.fade(this.actionTime, dur, REACTIONS.get(clip.name));
      this.current.setEffectiveWeight(this.actionWeight);
      if (this.actionTime >= dur) {
        finished = this.current.getClip().name;
        this.current.stop();
        this.current = null;
        this.actionTime = -1;
        this.actionWeight = 0;
      }
    }
    this.mixer.update(dt);
    for (const s of this.sway) s.anim.copy(s.bone.quaternion);
    this.squint();
    this.root.updateMatrixWorld(true);

    const m = this.manifest;
    if (this.driver && this.acting && !this.soloAction) {
      // Blend the driver's limit with the rest limit by the fade, as the poses blend.
      this.nexus.limit.value =
        m.nexus_limit + (this.driverNexus - m.nexus_limit) * this.actionWeight;
      return finished;
    }
    const playing = this.soloAction ?? (this.acting ? this.current : null);
    this.nexus.limit.value = playing
      ? slamNexusAt(
          this.nexusCurve(playing.getClip().name),
          m.clips[playing.getClip().name]?.fps ?? m.fps,
          playing.time,
          m.nexus_limit,
        )
      : m.nexus_limit;
    return finished;
  }

  /**
   * True while the yield may not touch this arm: a solo clip, or an action. An action plays over the
   * rest-spread pose (the arm eased there while preparing), so there is no idle sway left to yield.
   */
  get yieldLocked(): boolean {
    return this.soloAction !== null || this.acting;
  }

  /**
   * Lean away (yield): the whole arm turns about its sway root by `leanAngle` radians around `leanAxis`
   * (world space), on top of its sway. Set by the live guard to tilt the arm away from a neighbour.
   */
  leanAngle = 0;
  readonly leanAxis = new THREE.Vector3(0, 0, 1);
  private readonly leanQ = new THREE.Quaternion();
  private readonly parentQ = new THREE.Quaternion();
  private readonly axisLocal = new THREE.Vector3();

  /** The bones a shudder shakes: the arm's sway chain, and the hand's. */
  get shudderBones(): { arm: THREE.Object3D[]; hand: THREE.Object3D[] } {
    const arm = this.sway.map((s) => s.bone);
    return { arm, hand: this.hand.map((h) => h.bone).filter((bone) => !arm.includes(bone)) };
  }

  /** World position of the sway root (the pivot of the lean). */
  swayRootPosition(out: THREE.Vector3): THREE.Vector3 {
    const top = this.sway[0]?.bone;
    return top ? top.getWorldPosition(out) : this.root.getWorldPosition(out);
  }

  /** World matrices down to the sway chain; pose(), which always follows, does the chain and hand. */
  private updateAboveSway(): void {
    const top = this.sway[0]?.bone;
    if (top?.parent) top.parent.updateWorldMatrix(true, false);
    else this.root.updateMatrixWorld(true);
  }

  /**
   * Applies the yield: turns the sway bones from the animated pose toward the hold pose
   * (scale 1 = as animated, 0 = rest spread). Fingers are untouched. Returns the hand capsules for this
   * pose, so the yield solver can test a scale. Locked arms always use scale 1.
   */
  pose(scale: number): Capsule[] {
    const s = this.yieldLocked ? 1 : Math.max(0, Math.min(1, scale));
    for (const { bone, hold, anim } of this.sway) {
      if (s >= 1) bone.quaternion.copy(anim);
      else bone.quaternion.slerpQuaternions(hold, anim, s);
    }
    const top0 = this.sway[0]?.bone;
    if (top0 && this.leanAngle !== 0 && top0.parent) {
      // Rotate about a world axis: take the axis into the root's parent frame, then premultiply.
      top0.parent.getWorldQuaternion(this.parentQ);
      this.axisLocal.copy(this.leanAxis).applyQuaternion(this.parentQ.invert()).normalize();
      this.leanQ.setFromAxisAngle(this.axisLocal, this.leanAngle);
      top0.quaternion.premultiply(this.leanQ);
    }
    // Only the sway chain and the hand below it change with the scale; the bones above it were brought
    // up to date by update(), evalAt() or restore().
    const top = this.sway[0]?.bone;
    if (top) top.updateMatrixWorld(true);
    else this.root.updateMatrixWorld(true);
    return this.updateCapsules();
  }

  /**
   * The palm eye squints through `hurt`. Its lid is kept on the eye (`userData.lid`, which the
   * game's EyeController multiplies into the shared lid) and written to the eye directly for pages
   * that have no EyeController.
   */
  private squint(): void {
    const lid = this.actionName === 'hurt' ? hurtLid(this.actionTime) : 1;
    for (const eye of this.palmEyes) {
      eye.userData.lid = lid;
      if (eye.userData.lidDriven) continue; // the EyeController writes it, with everything else
      const uniforms = eyeUniformsOf(eye.material as THREE.Material);
      if (uniforms) uniforms.uOpen.value = lid;
    }
  }

  /** True if this body bone is out past the nexus far enough to be checked. */
  bodyChecked(b: BodyBone): boolean {
    const from = this.duringAction ? BODY_CHECK_FROM_NEXUS.action : BODY_CHECK_FROM_NEXUS.value;
    return this.nexus.limit.value - b.sHead >= from;
  }

  /**
   * Set while any arm plays an action. Arm bones are then checked only from further out (0.6), as the
   * slam was checked in Blender: an arm feeding out of the nexus passes the others' roots there.
   */
  duringAction = false;

  private readonly capsuleList: CapsuleList = Object.assign([], { bounds: undefined });

  /**
   * The frame the capsule checks measure in. Set to the figure group, so the checks stay in the
   * figure's native units when the figure is scaled to metres (the capsule radii are native).
   */
  measureFrame: THREE.Object3D | null = null;

  /** The measuring frame's inverse world matrix, refreshed once per update (refreshMeasure). */
  private readonly measureInverse = new THREE.Matrix4();

  /** Re-reads the measuring frame's world matrix (call once per update, not per point). */
  refreshMeasure(): void {
    if (this.measureFrame) this.measureInverse.copy(this.measureFrame.matrixWorld).invert();
  }

  /** Converts a world point into the measuring frame, in place; a no-op when no frame is set. */
  toMeasure(v: THREE.Vector3): THREE.Vector3 {
    return this.measureFrame ? v.applyMatrix4(this.measureInverse) : v;
  }

  /**
   * World-space capsules for the arm: the hand (palm and fingers), then every chain bone that is clear
   * of the nexus. Call after the world matrices are up to date.
   */
  updateCapsules(): Capsule[] {
    this.capsuleList.length = 0;
    this.capsuleList.bounds = undefined; // the capsules move: measure them again
    // Bone world matrices are already current here (pose() has just updated them), so they are read
    // directly. getWorldPosition() and localToWorld() would rebuild the whole parent chain per call.
    for (const h of this.hand) this.placeCapsule(h);
    for (const bodyBone of this.body) if (this.bodyChecked(bodyBone)) this.placeCapsule(bodyBone);
    return this.capsuleList;
  }

  /** Sets a bone's capsule from its world matrix, in the measuring frame, and adds it to the list. */
  private placeCapsule(bone: HandBone): void {
    const world = bone.bone.matrixWorld;
    this.toMeasure((bone.capsule.a as THREE.Vector3).setFromMatrixPosition(world));
    this.toMeasure((bone.capsule.b as THREE.Vector3).set(0, bone.length, 0).applyMatrix4(world));
    this.capsuleList.push(bone.capsule);
  }
}
