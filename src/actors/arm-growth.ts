import * as THREE from 'three';
import type { NexusClip } from '../fx/spectral-arm';

/** What growing needs of an arm (BodhiArmRig has it). */
export interface GrowingArm {
  readonly root: THREE.Object3D;
  /** The chain, root to wrist; `sHead` falls towards the hand. */
  readonly body: ReadonlyArray<{ readonly bone: THREE.Object3D; readonly sHead: number }>;
  /** The palm first. */
  readonly hand: ReadonlyArray<{ readonly bone: THREE.Object3D; readonly length: number }>;
  readonly nexus: NexusClip;
}

interface Saved {
  readonly bone: THREE.Object3D;
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
}

/** Of the palm's length: how far its fingers reach past its base, so they start hidden too. */
const HAND_REACH = 2.6;

/**
 * Grows an arm out of the nexus on Bodhi's back. The arm keeps its pose, but is drawn back along its
 * own curve, hand and all, and the length still inside him is hidden (the nexus limit): so the hand
 * comes out first and the arm follows it, as in a slam.
 *
 * Lies over the arm's pose: `undo` before the arm is posed each frame, `apply` after.
 */
export class ArmGrowth {
  private readonly bones: THREE.Object3D[];
  private readonly saved: Saved[];
  private readonly at: THREE.Vector3[];
  private readonly turn: THREE.Quaternion[];
  private readonly along: number[];
  private readonly scale = new THREE.Vector3();
  private readonly toRoot = new THREE.Matrix4();
  private readonly placed = new THREE.Matrix4();
  private readonly parent = new THREE.Matrix4();
  private readonly spot = new THREE.Vector3();
  private readonly facing = new THREE.Quaternion();
  private readonly palmTurn = new THREE.Quaternion();
  /** What sits on the palm and is not cut at the nexus with the skin: its eye. */
  private readonly eyes: THREE.Object3D[] = [];
  private limit = 0;
  private applied = false;

  constructor(private readonly arm: GrowingArm) {
    const palm = arm.hand[0]?.bone;
    if (!palm) throw new Error('arm growth: no palm');
    this.bones = [...arm.body.map(({ bone }) => bone), palm];
    this.saved = this.bones.map((bone) => ({
      bone,
      position: new THREE.Vector3(),
      quaternion: new THREE.Quaternion(),
    }));
    palm.traverse((obj) => {
      if (obj.name.startsWith('eye_')) this.eyes.push(obj);
    });
    this.at = this.bones.map(() => new THREE.Vector3());
    this.turn = this.bones.map(() => new THREE.Quaternion());
    this.along = this.bones.map(() => 0);
  }

  /** Where the arm leaves his back, in the world, as posed now. */
  nexus(out: THREE.Vector3): THREE.Vector3 {
    const { body, nexus } = this.arm;
    const next = body.findIndex(({ sHead }) => sHead < nexus.limit.value);
    const a = body[Math.max(0, next - 1)];
    const b = body[Math.max(0, next)];
    if (!a || !b) return out.setFromMatrixPosition(this.arm.root.matrixWorld);
    const share = a === b ? 0 : (a.sHead - nexus.limit.value) / (a.sHead - b.sHead);
    this.spot.setFromMatrixPosition(b.bone.matrixWorld);
    return out.setFromMatrixPosition(a.bone.matrixWorld).lerp(this.spot, share);
  }

  /** Takes the last `apply` back off, before the arm is posed. */
  undo(): void {
    if (!this.applied) return;
    for (const { bone, position, quaternion } of this.saved) {
      bone.position.copy(position);
      bone.quaternion.copy(quaternion);
    }
    for (const eye of this.eyes) eye.visible = true;
    this.arm.nexus.limit.value = this.limit;
    this.applied = false;
  }

  /** Shows `share` of the arm: 0 none, 1 all of it (its pose is then left alone). */
  apply(share: number): void {
    this.undo();
    const { root, nexus, body, hand } = this.arm;
    root.visible = share > 0.001;
    if (share >= 1 || !root.visible) return;
    root.updateWorldMatrix(true, true);
    this.toRoot.copy(root.matrixWorld).invert();
    this.bones.forEach((bone, i) => {
      this.saved[i]?.position.copy(bone.position);
      this.saved[i]?.quaternion.copy(bone.quaternion);
      const at = this.at[i];
      const turn = this.turn[i];
      if (!at || !turn) return;
      this.placed.multiplyMatrices(this.toRoot, bone.matrixWorld).decompose(at, turn, this.scale);
      const before = this.at[i - 1];
      this.along[i] = before ? (this.along[i - 1] ?? 0) + at.distanceTo(before) : 0;
    });
    this.limit = nexus.limit.value;
    this.applied = true;

    // The palm turns with the end of the arm: its turn is kept as it is against the last bone's.
    const last = this.bones.length - 1;
    const wrist = this.turn[last - 1];
    const palm = this.turn[last];
    if (!wrist || !palm) return;
    this.palmTurn.copy(wrist).invert().multiply(palm);
    palm.copy(wrist);

    const wristAt = body.at(-1)?.sHead ?? 0;
    const tip = wristAt - (hand[0]?.length ?? 0) * HAND_REACH;
    const back = (1 - share) * (this.limit - tip);
    nexus.limit.value = this.limit - back;
    // The palm's eye shows once the whole palm is out.
    for (const eye of this.eyes) eye.visible = nexus.limit.value > wristAt;
    const first = this.bones[0];
    if (first?.parent) this.parent.multiplyMatrices(this.toRoot, first.parent.matrixWorld);
    this.bones.forEach((bone, i) => {
      this.sample((this.along[i] ?? 0) - back);
      if (i === last) this.facing.multiply(this.palmTurn);
      this.scale.setFromMatrixScale(bone.matrixWorld);
      this.scale.divide(this.spare.setFromMatrixScale(root.matrixWorld));
      this.placed.compose(this.spot, this.facing, this.scale);
      this.parent.invert().multiply(this.placed);
      this.parent.decompose(bone.position, bone.quaternion, this.scale);
      this.parent.copy(this.placed);
    });
    root.updateMatrixWorld(true);
  }

  private readonly spare = new THREE.Vector3();

  /** The place and turn `length` along the arm as posed (before its start: straight on back). */
  private sample(length: number): void {
    const { along, at, turn } = this;
    let i = 0;
    while (i < along.length - 2 && (along[i + 1] ?? 0) <= length) i += 1;
    const [a, b, p, q] = [at[i], at[i + 1], turn[i], turn[i + 1]];
    if (!a || !b || !p || !q) return;
    const from = along[i] ?? 0;
    const share = (length - from) / Math.max(1e-6, (along[i + 1] ?? 0) - from);
    this.spot.lerpVectors(a, b, share);
    this.facing.slerpQuaternions(p, q, Math.min(1, Math.max(0, share)));
  }
}
