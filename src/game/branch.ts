import * as THREE from 'three';
import { loadGltf } from '../core/assets';
import { BRANCH } from './config';

/** The Branch player body with its clips. Clips are In Place; code moves the pivot (§6.4). */
export interface BranchPlayer {
  /** The pivot: set its position and yaw. The body is scaled and stood on the floor inside it. */
  root: THREE.Group;
  /** The glTF scene inside the pivot, scaled and stood on the floor. */
  model: THREE.Object3D;
  /**
   * A bone's rest matrix in the model's own frame (scale 1, at the origin), from before any clip
   * plays. Parts are exported in that frame, so they attach against it (as in the debug page).
   */
  restMatrix(boneName: string): THREE.Matrix4 | undefined;
  mixer: THREE.AnimationMixer;
  /** Crossfades to a clip by name, looping. A no-op if it is already playing. */
  play(name: string, fadeSeconds?: number): void;
  /** Plays a clip once on the whole body and holds its last pose. Returns its length in seconds. */
  playOnce(name: string, fadeSeconds?: number): number;
  /**
   * Plays a clip once on the upper body only (spine, arms, head), over whatever the legs play.
   * Used for equip and unequip, so Branch keeps running while he stows or draws the bow.
   * `timeScale` plays it faster (above 1) or slower. Returns how long it takes, in seconds.
   */
  playUpperOnce(name: string, fadeSeconds?: number, timeScale?: number): number;
  /** Ends an upper-body clip: the upper body rejoins the legs' clip, in step with it. */
  endUpper(fadeSeconds?: number): void;
  /**
   * Plays the looping move clip at `pace` (1 normal), on the legs and on the upper body while it
   * follows them, so the feet keep pace with a slowed walk. Upper-body clips (shots, bow changes)
   * keep their own speed. Call after `play` each frame.
   */
  setPace(pace: number): void;
  /** Materials to patch, for the occluder dither. */
  materials: THREE.MeshStandardMaterial[];
  /**
   * Bends the spine to aim up or down, after the mixer has posed the frame. `pitch` is in
   * radians, positive up; `weight` (0 to 1) eases it in and out. `axisYaw` is the facing the bend
   * tips (the shaft's, so it tips the arrow straight up); it defaults to the body's. The clips
   * overwrite the spine each frame, so the bend never builds up.
   */
  applyAimPitch(pitch: number, weight: number, axisYaw?: number): void;
  /** The upper body's clip (it decides the bow, string and arrow), or '' before the first. */
  readonly clipName: string;
  /** How far through the upper body's clip, 0 to 1. */
  readonly progress: number;
  /** The same in seconds. */
  readonly clipSeconds: number;
}

/** Ankle height above the floor: the soles sit on the floor, not the ankle bones. */
const ANKLE_HEIGHT = 0.08;

/**
 * Lowest foot bone and top of the head, in the model's own space at scale 1.
 * Bones drive the rendered pose, so their world positions give the true span.
 */
function boneSpan(model: THREE.Object3D): { low: number; high: number } {
  model.updateMatrixWorld(true);
  let low = Infinity;
  let high = -Infinity;
  const p = new THREE.Vector3();
  model.traverse((obj) => {
    if (!(obj instanceof THREE.Bone)) return;
    const name = obj.name;
    if (!/Foot|Toe/.test(name) && !/HeadTop_End/.test(name)) return;
    obj.getWorldPosition(p);
    if (/Foot|Toe/.test(name)) low = Math.min(low, p.y);
    else high = Math.max(high, p.y);
  });
  return { low, high };
}

export async function loadBranch(url = '/models/branch_player.glb'): Promise<BranchPlayer> {
  const gltf = await loadGltf(url);
  const model = gltf.scene;
  // Scale to the real height, and stand the feet on the pivot's floor.
  const root = new THREE.Group();
  root.name = 'branch_pivot';
  root.add(model);

  const mixer = new THREE.AnimationMixer(model);
  const actions = new Map<string, THREE.AnimationAction>();
  for (const clip of gltf.animations) {
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    actions.set(clip.name, action);
  }
  // Each clip is also split in two: the upper body (the spine and everything above it) and the
  // rest (hips and legs). Playback runs on those halves, so the upper body can play its own clip.
  const upperBones = new Set<string>();
  model.getObjectByName('mixamorigSpine')?.traverse((obj) => upperBones.add(obj.name));
  const isUpper = (track: THREE.KeyframeTrack): boolean =>
    upperBones.has(track.name.split('.')[0] ?? '');
  const legActions = new Map<string, THREE.AnimationAction>();
  const upperActions = new Map<string, THREE.AnimationAction>();
  for (const clip of gltf.animations) {
    const legs = new THREE.AnimationClip(
      `${clip.name}#legs`,
      clip.duration,
      clip.tracks.filter((t) => !isUpper(t)),
    );
    const upper = new THREE.AnimationClip(
      `${clip.name}#upper`,
      clip.duration,
      clip.tracks.filter(isUpper),
    );
    legActions.set(clip.name, mixer.clipAction(legs));
    upperActions.set(clip.name, mixer.clipAction(upper));
  }
  // Rest matrices first: the parts are exported against the rest pose at the origin.
  model.updateMatrixWorld(true);
  const rest = new Map<string, THREE.Matrix4>();
  model.traverse((obj) => {
    if (obj instanceof THREE.Bone) rest.set(obj.name, obj.matrixWorld.clone());
  });
  // Ground on the idle pose, which is what the player shows. The bind pose gives
  // a different span, so sample the clip first and read the bones after it.
  const idle = actions.get('idle') ?? actions.values().next().value;
  if (idle) {
    idle.reset().play();
    mixer.update(0);
  }
  // Measure the posed bones, then fit scale and floor. Two passes: the second
  // measures the transformed model, so the result does not depend on the first.
  model.scale.setScalar(1);
  model.position.set(0, 0, 0);
  for (let pass = 0; pass < 2; pass++) {
    const span = boneSpan(model);
    const height = Math.max(1e-3, span.high - span.low);
    const scale = model.scale.x * (BRANCH.height / height);
    const lowLocal = (span.low - model.position.y) / model.scale.x;
    model.scale.setScalar(scale);
    model.position.y = ANKLE_HEIGHT - lowLocal * scale;
  }
  // The halves take over from here; the whole-body idle was only for measuring.
  idle?.stop();
  legActions.get('idle')?.play();
  upperActions.get('idle')?.play();
  mixer.update(0);
  const materials: THREE.MeshStandardMaterial[] = [];
  model.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    // A skinned mesh's bounds come from its rest pose, so a close camera could cull the body.
    if (obj instanceof THREE.SkinnedMesh) obj.frustumCulled = false;
    for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (material instanceof THREE.MeshStandardMaterial) materials.push(material);
    }
  });

  // The aim bend is shared by the three spine bones, so the torso curves instead of kinking.
  const spine = ['mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2']
    .map((name) => model.getObjectByName(name))
    .filter((bone): bone is THREE.Object3D => bone !== undefined);
  const right = new THREE.Vector3();
  const boneWorld = new THREE.Quaternion();
  const bend = new THREE.Quaternion();
  const applyAimPitch = (pitch: number, weight: number, axisYaw = root.rotation.y): void => {
    const angle = (pitch * Math.min(1, Math.max(0, weight))) / Math.max(1, spine.length);
    if (angle === 0 || spine.length === 0) return;
    // The facing's right: rotating about it by +angle raises the front.
    right.set(-Math.cos(axisYaw), 0, Math.sin(axisYaw));
    root.updateMatrixWorld(true);
    for (const bone of spine) {
      bone.getWorldQuaternion(boneWorld);
      const axis = right.clone().applyQuaternion(boneWorld.invert()).normalize();
      bone.quaternion.multiply(bend.setFromAxisAngle(axis, angle));
      bone.updateMatrixWorld(true);
    }
  };

  /** One half of the body: its playing action, with crossfades. */
  const channel = (pool: Map<string, THREE.AnimationAction>) => {
    let current: THREE.AnimationAction | null = null;
    let name = '';
    return {
      get name() {
        return name;
      },
      get action() {
        return current;
      },
      start(
        next: string,
        loop: boolean,
        fadeSeconds: number,
        syncTime?: number,
        timeScale = 1,
      ): THREE.AnimationAction | null {
        const action = pool.get(next) ?? pool.get('idle');
        if (!action || action === current) return null;
        action.reset();
        if (loop) {
          action.setLoop(THREE.LoopRepeat, Infinity);
          action.clampWhenFinished = false;
        } else {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = true;
        }
        // reset() keeps the last time scale, so it is always set.
        action.setEffectiveTimeScale(timeScale);
        if (syncTime !== undefined) action.time = syncTime;
        action.play();
        if (current) current.crossFadeTo(action, fadeSeconds, false);
        current = action;
        name = next;
        return action;
      },
    };
  };
  const legs = channel(legActions);
  const upper = channel(upperActions);
  /** The clip the upper body plays by itself (equip, unequip), or null when it follows the legs. */
  let upperOnly: string | null = null;
  return {
    root,
    model,
    restMatrix: (boneName) => rest.get(boneName),
    applyAimPitch,
    mixer,
    materials,
    get clipName() {
      return upper.name;
    },
    get clipSeconds() {
      return upper.action?.time ?? 0;
    },
    get progress() {
      const action = upper.action;
      if (!action) return 0;
      const duration = action.getClip().duration;
      return duration > 0 ? Math.min(1, action.time / duration) : 0;
    },
    play(name, fadeSeconds = 0.2) {
      const started = legs.start(name, true, fadeSeconds);
      if (upperOnly === null)
        upper.start(name, true, fadeSeconds, started?.time ?? legs.action?.time);
    },
    playOnce(name, fadeSeconds = 0.05) {
      upperOnly = null;
      const action = legs.start(name, false, fadeSeconds);
      upper.start(name, false, fadeSeconds);
      return action ? action.getClip().duration : 0;
    },
    playUpperOnce(name, fadeSeconds = 0.15, timeScale = 1) {
      upperOnly = name;
      const action = upper.start(name, false, fadeSeconds, undefined, timeScale);
      return action ? action.getClip().duration / timeScale : 0;
    },
    setPace(pace) {
      legs.action?.setEffectiveTimeScale(pace);
      if (upperOnly === null) upper.action?.setEffectiveTimeScale(pace);
    },
    endUpper(fadeSeconds = 0.2) {
      if (upperOnly === null) return;
      upperOnly = null;
      upper.start(legs.name, true, fadeSeconds, legs.action?.time);
    },
  };
}
