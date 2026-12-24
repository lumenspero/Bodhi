import * as THREE from 'three';
import { loadGltf } from '../core/assets';
import { applyBodyShading, bodyUniformsOf, fitHoodVoid, type HoodFrame } from '../fx/body-shading';
import { applyDissolve } from '../fx/dissolve';
import { applyEyeMaterial, eyeUniformsOf } from '../fx/eye-material';
import { hurtLid } from './bodhi-arm-rig';
import { Shudder } from './shudder';
import { BELL_STUN } from '../game/config';

/** The rigged body (tools/blender/rig_body.py, hurt_head.py, tools/finish_body_rig.mjs). */
export const BODY_RIG_URL = '/models/bodhi_body_rig.glb'; // the game passes bodyUrl() (figure-urls)
/** Seconds the hurt clip takes to blend in: at once, so the snap back is not swallowed. */
const HURT_FADE_IN = 0.06;

/**
 * Bodhi's body, rigged (a fixed root and a head bone) with its hurt reaction: struck in the face
 * eye, the head snaps back and twists side to side, and the eye squints.
 *
 * The face eye is moved off the head bone into an anchor in the body's own frame, which follows the
 * head bone's movement from rest (`headFrame`). The gaze keeps placing the eye in the body's frame as
 * before, and the eye rides the head through the anchor. The hood void follows the head too: here,
 * unless the gaze drives it (`gazeDrivesHood`, set by the game, which hands the gaze `headFrame`).
 */
export class BodhiBody {
  readonly mixer: THREE.AnimationMixer;
  /** The head bone's movement from rest, in the body's frame (identity at rest). */
  readonly headFrame = new THREE.Matrix4();
  /** Set when the gaze places the hood void (it then needs `headFrame`). */
  gazeDrivesHood = false;
  private readonly hurt: THREE.AnimationAction | null;
  private hurtTime = -1;
  private readonly anchor = new THREE.Group();
  private readonly headBone: THREE.Object3D;
  /** The bell's shudder, laid over the head's pose: how hard (0 to 1) and its clock. */
  readonly shudder = { amount: 0, seconds: 0 };
  private readonly headShudder: Shudder;
  private readonly headRestInverse = new THREE.Matrix4();
  private readonly faceEyes: THREE.Mesh[] = [];
  private readonly hood: HoodFrame | undefined;
  private readonly tmp = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly worldQ = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();

  private constructor(
    readonly root: THREE.Object3D,
    clips: THREE.AnimationClip[],
  ) {
    root.name = 'body';
    root.updateMatrixWorld(true);
    // The loader binds skins before any matrix is computed; the mesh's own transform (its vertices
    // are in mesh units, as the body shader expects) is the bind matrix.
    root.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) {
        obj.bind(obj.skeleton, obj.matrixWorld.clone());
        obj.frustumCulled = false; // the rest bounds do not cover the recoil
      }
    });
    const head = root.getObjectByName('head');
    if (!head) throw new Error('bodhi_body_rig: no head bone');
    this.headBone = head;
    this.headShudder = new Shudder([{ bone: head, angle: (BELL_STUN.headDeg * Math.PI) / 180 }]);
    this.headRestInverse.copy(this.headInBody()).invert();

    // The face eye: off the head bone, into the anchor, keeping its place in the body's frame.
    this.anchor.name = 'head_anchor';
    this.anchor.matrixAutoUpdate = false;
    root.add(this.anchor);
    const eyes: THREE.Mesh[] = [];
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name.startsWith('eye_face')) eyes.push(obj);
    });
    for (const eye of eyes) {
      this.anchor.attach(eye);
      this.faceEyes.push(eye);
    }

    applyEyeMaterial(root);
    applyBodyShading(root);
    this.hood = fitHoodVoid(root);
    applyDissolve(root);
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    this.mixer = new THREE.AnimationMixer(root);
    const clip = clips.find((c) => c.name === 'hurt');
    this.hurt = clip ? this.mixer.clipAction(clip) : null;
    if (this.hurt) {
      this.hurt.setLoop(THREE.LoopOnce, 1);
      this.hurt.clampWhenFinished = false;
    }
  }

  static async load(url = BODY_RIG_URL): Promise<BodhiBody> {
    const gltf = await loadGltf(url);
    return new BodhiBody(gltf.scene, gltf.animations);
  }

  /** Whether the hurt reaction is playing. */
  get hurting(): boolean {
    return this.hurtTime >= 0;
  }

  /** Plays the hurt reaction (restarts it if it is already playing). */
  playHurt(): boolean {
    if (!this.hurt) return false;
    this.hurt.reset();
    this.hurt.setEffectiveWeight(1);
    this.hurt.fadeIn(HURT_FADE_IN);
    this.hurt.play();
    this.hurtTime = 0;
    return true;
  }

  /** One frame: the clip, then the head anchor, the squint and (unless the gaze has it) the hood void. */
  update(dt: number): void {
    if (this.hurtTime >= 0) {
      this.hurtTime += dt;
      const duration = this.hurt?.getClip().duration ?? 0;
      if (this.hurtTime >= duration) {
        this.hurt?.stop();
        this.hurtTime = -1;
      }
    }
    this.headShudder.undo();
    this.mixer.update(dt);
    this.headShudder.apply(this.shudder.amount, this.shudder.seconds);
    this.root.updateMatrixWorld(true);
    this.headFrame.multiplyMatrices(this.headInBody(), this.headRestInverse);
    this.anchor.matrix.copy(this.headFrame);
    this.anchor.matrixWorldNeedsUpdate = true;

    const lid = this.hurtTime >= 0 ? hurtLid(this.hurtTime) : 1;
    for (const eye of this.faceEyes) {
      eye.userData.lid = lid;
      const uniforms = eyeUniformsOf(eye.material as THREE.Material);
      if (uniforms) uniforms.uOpen.value = lid;
    }
    if (!this.gazeDrivesHood) this.followHood();
  }

  /** The head bone's matrix in the body's frame. */
  private headInBody(): THREE.Matrix4 {
    this.headBone.updateWorldMatrix(true, false);
    return this.tmp.copy(this.root.matrixWorld).invert().multiply(this.headBone.matrixWorld);
  }

  /** The hood void at rest (fitHoodVoid, body frame), carried by the head's movement into the world. */
  private followHood(): void {
    if (!this.hood) return;
    this.root.getWorldQuaternion(this.worldQ);
    this.root.getWorldScale(this.s);
    this.q.setFromRotationMatrix(this.headFrame);
    this.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj.name.startsWith('eye_')) return;
      const uniforms = bodyUniformsOf(obj.material as THREE.Material);
      if (!uniforms || !this.hood) return;
      uniforms.uHoodCentre.value
        .copy(this.hood.centre)
        .applyMatrix4(this.headFrame)
        .applyMatrix4(this.root.matrixWorld);
      uniforms.uHoodAxis.value
        .copy(this.hood.axis)
        .applyQuaternion(this.q)
        .applyQuaternion(this.worldQ);
      uniforms.uHoodUp.value
        .copy(this.hood.up)
        .applyQuaternion(this.q)
        .applyQuaternion(this.worldQ);
      uniforms.uHoodSide.value
        .copy(this.hood.side)
        .applyQuaternion(this.q)
        .applyQuaternion(this.worldQ);
      uniforms.uHoodScale.value = this.s.x;
    });
  }
}
