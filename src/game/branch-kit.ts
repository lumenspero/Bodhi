import * as THREE from 'three';
import { loadGltf } from '../core/assets';
import { endingBack, endingGrip } from '../actors/bow-ending';
import { ARM_SMOKE } from './config';
import { ArmSmoke, type ArmSmokeOptions } from '../fx/arm-smoke';
import type { BranchPlayer } from './branch';
import { STEAM_LAYER } from './stage';

/**
 * Branch's antlers, quiver, bow, string and arrows (§6.4), attached to the rigged body. These are
 * the debug page's defaults with no sliders: antlers and bow glow green, the string is a glowing
 * cord, the arrows rest in the quiver and fly on release, and the steam matches Bodhi's.
 */

const GREEN = 0x3dff88;
const ARROW_LENGTH = 0.75;
/** Nock to the point of the head, along the arrow (the head sits past the shaft's end). */
const ARROW_TIP = ARROW_LENGTH + 0.05;
const FLIGHT_SPEED = 40;
const FLIGHT_SECONDS = 1.5;
const BOW_SCALE = 0.8;
/** Bow tilt about the view axis, and its hand offset and rotation. Measured in the debug page. */
const BOW_TILT_DEG = 55;
const BOW_OFFSET = { x: -0.06, y: 0.07, z: 0.01 };
const BOW_ROT_DEG = { x: -90, y: 90, z: 8 };
/** The string's tips, measured from the bow's string vertex groups, in Blender Z-up converted to glTF. */
const STRING_TOP = { x: 0.185, y: 0.733, z: 0 };
const STRING_BOTTOM = { x: 0.185, y: -0.662, z: 0 };
/** Where the shaft passes the bow, so the arrow rests on the riser. */
const ARROW_REST = { x: 0.02, y: 0.04, z: 0.02 };
/** Right-hand bone that draws the string. */
const DRAW_BONE = 'mixamorig:RightHandIndex2';
/** Bones the loader sanitises: three.js drops ':' from node names. */
const bone = (name: string): string => name.replace(/[[\].:/]/g, '');

interface Span {
  from: number;
  until: number;
}
const AIM_CLIPS = ['aim_hold', 'aim_walk_fwd', 'aim_walk_back', 'aim_walk_left', 'aim_walk_right'];
const PULL_WINDOWS: Record<string, Span> = {
  nock_draw: { from: 0.55, until: 1 },
  release: { from: 0, until: 0.12 },
  ...Object.fromEntries(AIM_CLIPS.map((name) => [name, { from: 0, until: 1 }])),
};
const ARROW_WINDOWS: Record<string, Span> = {
  nock_draw: { from: 0.15, until: 1 },
  release: { from: 0, until: 0.12 },
  ...Object.fromEntries(AIM_CLIPS.map((name) => [name, { from: 0, until: 1 }])),
};
/**
 * When the bow changes hands during equip and unequip, as a fraction of the clip. Equip takes it
 * off the back late in the clip; unequip puts it on the back part way through.
 */
const BOW_SWAP = { equip_bow: 0.35, unequip_bow: 0.6 } as const;
/**
 * The stored bow: on the back beside the quiver. Its diagonal comes from the debug page, as a hand
 * offset in the idle pose (x 0.065, y -0.51, z 0.025 m; rot -98, 40, -59 deg; tilt 55); it is then
 * laid flat on the back (BACK_DEPTH) and fixed to the chest bone, so it rides there whatever the arms do.
 */
const STORED_HAND_OFFSET = { x: 0.065, y: -0.51, z: 0.025 };
const STORED_HAND_ROT_DEG = { x: -98, y: 40, z: -59 };
const BACK_BONE = 'mixamorig:Spine2';
/**
 * Stored flat: the bow's plane (limbs and string) lies parallel to the back, keeping the diagonal
 * from the debug-page pose, this far behind the chest bone in metres (the back of the hoodie).
 */
const BACK_DEPTH = 0.17;

function inSpan(span: Span | undefined, progress: number): boolean {
  return span !== undefined && progress >= span.from && progress <= span.until;
}

const ARROW_MATERIAL = new THREE.MeshStandardMaterial({
  color: 0x0c1410,
  emissive: GREEN,
  emissiveIntensity: 0.3,
  roughness: 0.6,
});
const FLETCH_MATERIAL = new THREE.MeshStandardMaterial({
  color: 0x0c1410,
  emissive: GREEN,
  emissiveIntensity: 0.45,
  side: THREE.DoubleSide,
});

/** A placeholder arrow in metres: nock at the origin, tip along +Y. */
function buildArrow(): THREE.Group {
  const arrow = new THREE.Group();
  const shaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.004, 0.004, ARROW_LENGTH, 6),
    ARROW_MATERIAL,
  );
  shaft.position.y = ARROW_LENGTH / 2;
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.012, 0.05, 8), ARROW_MATERIAL);
  head.position.y = ARROW_LENGTH + 0.025;
  arrow.add(shaft, head);
  for (let i = 0; i < 3; i++) {
    const vane = new THREE.Mesh(new THREE.PlaneGeometry(0.02, 0.09), FLETCH_MATERIAL);
    const angle = (i * Math.PI * 2) / 3;
    vane.position.set(Math.cos(angle) * 0.012, 0.07, Math.sin(angle) * 0.012);
    vane.rotation.y = -angle;
    arrow.add(vane);
  }
  return arrow;
}

/** Places a cylinder segment between two points, in the same local frame as the parent. */
function placeSegment(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, radius: number): void {
  const dir = new THREE.Vector3().subVectors(b, a);
  const length = dir.length();
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  if (length > 0) mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.scale.set(radius, Math.max(length, 1e-4), radius);
}

/**
 * The kit's view of the ammo (src/game/ammo.ts): how many arrows Branch has, quiver slots waiting
 * to pop back in, and who to tell when an arrow leaves the bow.
 */
interface KitAmmo {
  count: number;
  pops: number;
  onLaunch: () => void;
  /** Each step a flying arrow moves, its path; true stops the arrow (it hit something). */
  onArrowStep: (from: THREE.Vector3, to: THREE.Vector3) => boolean;
  /** Takes away the arrow in the air and the one on the string. */
  recall: () => void;
}

/** How long a respawned quiver arrow takes to pop in, with its burst of steam, in seconds. */
const POP_SECONDS = 0.45;

/** Context the kit needs from the game: where steam is drawn, and the scene to add to. */
export interface KitContext {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
}

/** Life of Branch's steam in seconds: short, so a running trail stays a few metres long. */
const STEAM_LIFE = { lifeMin: 1.0, lifeMax: 1.8 };
/** A flying arrow covers 40 m a second, so its trail lives briefly. */
const ARROW_TRAIL_LIFE = { lifeMin: 0.4, lifeMax: 0.7 };

/**
 * Steam from each source's surface in the green glow colour, with Bodhi's arm-smoke module and
 * the debug page's sizes. It stays in the world, so it trails as Branch moves, with a short life
 * so the trail stays short. It is drawn on the steam layer, after bloom, like the debug page (Stage).
 */
function steamFor(
  ctx: KitContext,
  sources: Array<{ source: THREE.Object3D; shown: () => boolean; boost?: () => number }>,
  amount: number,
  size: number,
  endSize: number,
  followers: Array<(dt: number) => void>,
  life: { lifeMin: number; lifeMax: number } = STEAM_LIFE,
  /** Extra slots for short bursts above `amount` (the quiver's respawn puff). */
  burstParticles = 0,
): void {
  // Only as many slots as can be alive at once: rate x amount x longest life, with headroom.
  // Each system simulates and uploads every slot each step, so 1,000 each cost far more than needed.
  const alive = ARM_SMOKE.ratePerAmount * amount * life.lifeMax;
  const maxParticles = Math.ceil(alive * 1.25) + 16 + burstParticles;
  const options: ArmSmokeOptions = {
    ...ARM_SMOKE,
    ...life,
    colour: GREEN,
    size,
    endSize,
    maxParticles,
  };
  for (const { source, shown, boost } of sources) {
    const steam = new ArmSmoke([source], options, Math.random);
    steam.setBrightness(0.6);
    steam.points.layers.set(STEAM_LAYER);
    ctx.scene.add(steam.points);
    followers.push((dt) => {
      steam.setAmount(shown() ? amount + (boost?.() ?? 0) : 0);
      steam.setViewport(ctx.renderer.domElement.height, ctx.camera.fov);
      steam.update(dt);
    });
  }
}

/** A bone's scale in the model's own frame, at rest: offsets in metres are divided by it. */
function restScale(branch: BranchPlayer, boneName: string): number {
  const matrix = branch.restMatrix(bone(boneName));
  if (!matrix) throw new Error(`no rest pose for ${boneName}`);
  return new THREE.Vector3().setFromMatrixScale(matrix).x;
}

/**
 * Attaches a part GLB to a bone with the default offset. The part is exported in the model's
 * rest frame, so its pose under the bone is the inverse of the bone's rest matrix. This matches
 * the debug page, which attaches at rest with the model at the origin.
 */
async function attachToBone(
  branch: BranchPlayer,
  boneName: string,
  url: string,
  startY: number,
): Promise<{ scene: THREE.Object3D; anchor: THREE.Object3D; boneScale: number }> {
  const target = branch.model.getObjectByName(bone(boneName));
  const matrix = branch.restMatrix(bone(boneName));
  if (!target || !matrix) throw new Error(`no bone ${boneName}`);
  const gltf = await loadGltf(url);
  const boneScale = restScale(branch, boneName);
  const anchor = new THREE.Object3D();
  target.add(anchor);
  anchor.add(gltf.scene);
  gltf.scene.matrix.copy(matrix).invert();
  gltf.scene.matrix.decompose(gltf.scene.position, gltf.scene.quaternion, gltf.scene.scale);
  anchor.position.set(0, startY / boneScale, 0);
  return { scene: gltf.scene, anchor, boneScale };
}

/** Antlers: green glow and steam from their surface. */
async function attachAntlers(
  ctx: KitContext,
  branch: BranchPlayer,
  followers: Array<(dt: number) => void>,
): Promise<void> {
  const { scene } = await attachToBone(
    branch,
    'mixamorig:Head',
    '/models/branch_antlers_rest.glb',
    -0.94,
  );
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (material instanceof THREE.MeshStandardMaterial) {
        material.emissive.setHex(GREEN);
        material.emissiveIntensity = 0.3;
      }
    }
  });
  steamFor(ctx, [{ source: scene, shown: () => true }], 0.3, 0.02, 0.1, followers);
}

/**
 * Five arrows resting in the quiver, tips down. The quiver's long axis and radius are measured
 * from its vertices, so the arrows follow its tilt and stay inside its walls.
 */
function fitQuiverArrows(
  ctx: KitContext,
  quiverScene: THREE.Object3D,
  arrowOut: { value: boolean },
  followers: Array<(dt: number) => void>,
  arrowLengthScale: { value: number },
  ammo: KitAmmo,
): void {
  quiverScene.updateMatrixWorld(true);
  const toQuiver = quiverScene.matrixWorld.clone().invert();
  const points: THREE.Vector3[] = [];
  quiverScene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const toLocal = new THREE.Matrix4().multiplyMatrices(toQuiver, obj.matrixWorld);
    const position = obj.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      points.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(toLocal));
    }
  });
  if (points.length === 0) return;
  const centroid = points
    .reduce((sum, v) => sum.add(v), new THREE.Vector3())
    .divideScalar(points.length);
  const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const v of points) {
    const d = [v.x - centroid.x, v.y - centroid.y, v.z - centroid.z];
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++)
        cov[r * 3 + c] = (cov[r * 3 + c] ?? 0) + (d[r] ?? 0) * (d[c] ?? 0);
  }
  const at = (r: number, c: number): number => cov[r * 3 + c] ?? 0;
  const axis = new THREE.Vector3(0, 1, 0);
  for (let k = 0; k < 40; k++) {
    axis
      .set(
        at(0, 0) * axis.x + at(0, 1) * axis.y + at(0, 2) * axis.z,
        at(1, 0) * axis.x + at(1, 1) * axis.y + at(1, 2) * axis.z,
        at(2, 0) * axis.x + at(2, 1) * axis.y + at(2, 2) * axis.z,
      )
      .normalize();
  }
  if (axis.y < 0) axis.negate();
  let low = Infinity;
  let high = -Infinity;
  const radii: number[] = [];
  const offset = new THREE.Vector3();
  for (const v of points) {
    offset.subVectors(v, centroid);
    const t = offset.dot(axis);
    low = Math.min(low, t);
    high = Math.max(high, t);
    radii.push(offset.addScaledVector(axis, -t).length());
  }
  radii.sort((x, y) => x - y);
  const wallRadius = radii[Math.floor(radii.length / 2)] ?? 0.05;
  const innerRadius = Math.max(0, wallRadius * 0.55 - 0.012);
  const floor = centroid.clone().addScaledVector(axis, low + 0.03);
  const along = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    axis.clone().negate(),
  );
  const fit = new THREE.Group();
  fit.name = 'quiver_fit';
  fit.position.copy(floor);
  fit.quaternion.copy(along);
  quiverScene.add(fit);
  const group = new THREE.Group();
  group.name = 'quiver_arrows';
  fit.add(group);
  const arrows = Array.from({ length: 5 }, () => {
    const arrow = buildArrow();
    group.add(arrow);
    return arrow;
  });
  const quiverLength = high - low;
  const insideLength = Math.max(0.1, quiverLength - 0.03);
  const fullLength = ARROW_LENGTH + 0.05;
  arrowLengthScale.value = THREE.MathUtils.clamp((insideLength + 0.12) / fullLength, 0.4, 1);
  const gravity = new THREE.Vector3(0, -1, 0).applyQuaternion(along.clone().invert());
  const downhill = Math.atan2(gravity.z, gravity.x);
  const variation = arrows.map((_, i) => ({
    tipAngle: (i * Math.PI * 2) / arrows.length + 0.4 * Math.sin(i * 12.9898),
    tipRadius: 0.35 + 0.3 * Math.abs(Math.sin(i * 78.233)),
    wallSpread: (i - (arrows.length - 1) / 2) / ((arrows.length - 1) / 2),
    lean: 0.75 + 0.25 * Math.abs(Math.sin(i * 39.425)),
    roll: i * 2.4 + 0.7 * Math.sin(i * 4.1),
  }));
  const spreadDeg = 70;
  const Y = new THREE.Vector3(0, 1, 0);
  const tip = new THREE.Vector3();
  const rest = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const roll = new THREE.Quaternion();
  const layout = (): void => {
    const length = fullLength * arrowLengthScale.value;
    const wall = Math.max(0, innerRadius);
    arrows.forEach((arrow, i) => {
      const v = variation[i];
      if (!v) return;
      tip.set(
        Math.cos(v.tipAngle) * wall * v.tipRadius,
        0,
        Math.sin(v.tipAngle) * wall * v.tipRadius,
      );
      const wallAngle = downhill + THREE.MathUtils.degToRad(spreadDeg) * v.wallSpread;
      const reach = wall * THREE.MathUtils.clamp(v.lean, 0, 1);
      rest.set(Math.cos(wallAngle) * reach, -insideLength, Math.sin(wallAngle) * reach);
      dir.subVectors(tip, rest).normalize();
      arrow.scale.setScalar(arrowLengthScale.value);
      arrow.position.copy(tip).addScaledVector(dir, -length);
      arrow.quaternion.setFromUnitVectors(Y, dir).multiply(roll.setFromAxisAngle(Y, v.roll));
    });
  };
  layout();
  // The quiver shows the arrows Branch has, less the one on the string. A slot that comes back
  // from a respawn pops in: it grows from the nock with a slight overshoot and a burst of steam.
  const pop = arrows.map(() => 0);
  let lastScale = arrowLengthScale.value;
  followers.push((dt) => {
    if (arrowLengthScale.value !== lastScale) {
      lastScale = arrowLengthScale.value;
      layout();
    }
    const shown = Math.max(0, ammo.count - (arrowOut.value ? 1 : 0));
    arrows.forEach((arrow, i) => {
      const visible = i < shown;
      if (visible && !arrow.visible && ammo.pops > 0) {
        ammo.pops -= 1;
        pop[i] = POP_SECONDS;
      }
      arrow.visible = visible;
      const left = Math.max(0, (pop[i] ?? 0) - dt);
      pop[i] = left;
      const t = 1 - left / POP_SECONDS;
      // Ease out with a small overshoot (back easing), so the arrow lands with a little bounce.
      const grow = left > 0 ? 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2 : 1;
      arrow.scale.setScalar(arrowLengthScale.value * Math.max(0.01, grow));
    });
  });
  steamFor(
    ctx,
    arrows.map((arrow, i) => ({
      source: arrow,
      shown: () => arrow.visible,
      boost: () => ((pop[i] ?? 0) > 0 ? 0.9 : 0),
    })),
    0.1,
    0.008,
    0.04,
    followers,
    STEAM_LIFE,
    Math.ceil(0.9 * ARM_SMOKE.ratePerAmount * POP_SECONDS * 1.25),
  );
}

async function attachQuiver(
  ctx: KitContext,
  branch: BranchPlayer,
  arrowOut: { value: boolean },
  followers: Array<(dt: number) => void>,
  arrowLengthScale: { value: number },
  ammo: KitAmmo,
): Promise<void> {
  const { scene } = await attachToBone(
    branch,
    'mixamorig:Hips',
    '/models/branch_quiver_rest.glb',
    -0.925,
  );
  fitQuiverArrows(ctx, scene, arrowOut, followers, arrowLengthScale, ammo);
}

/**
 * The bow's own axes in its holder's frame, from its vertices and the string's ends: `long` runs
 * tip to tip, `normal` is square to the plane the limbs and string share (the least spread).
 */
function bowAxes(
  bowRoot: THREE.Object3D,
  holder: THREE.Object3D,
  stringEnds: THREE.Vector3[],
): { long: THREE.Vector3; normal: THREE.Vector3; centre: THREE.Vector3 } {
  holder.updateMatrixWorld(true);
  const toHolder = holder.matrixWorld.clone().invert();
  const points: THREE.Vector3[] = stringEnds.map((v) => v.clone());
  bowRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const toLocal = new THREE.Matrix4().multiplyMatrices(toHolder, obj.matrixWorld);
    const position = obj.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i += 4) {
      points.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(toLocal));
    }
  });
  const centre = points
    .reduce((sum, v) => sum.add(v), new THREE.Vector3())
    .divideScalar(points.length);
  const cov = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0);
  const e = cov.elements;
  for (const v of points) {
    const d = [v.x - centre.x, v.y - centre.y, v.z - centre.z];
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) e[c * 3 + r] = (e[c * 3 + r] ?? 0) + (d[r] ?? 0) * (d[c] ?? 0);
  }
  const power = (start: THREE.Vector3, deflate: THREE.Vector3 | null): THREE.Vector3 => {
    const v = start.clone();
    for (let k = 0; k < 60; k++) {
      v.applyMatrix3(cov);
      if (deflate) v.addScaledVector(deflate, -v.dot(deflate));
      v.normalize();
    }
    return v;
  };
  const long = power(new THREE.Vector3(0.1, 1, 0.1), null);
  const wide = power(new THREE.Vector3(1, 0.1, 0.3), long);
  return { long, normal: new THREE.Vector3().crossVectors(long, wide).normalize(), centre };
}

/**
 * The bow in the left hand, with its green string, the held arrow on the draw, and the flying
 * arrow on release. The arrow is drawn when the clip pulls, and flies once the release passes
 * its window.
 */
async function attachBow(
  ctx: KitContext,
  branch: BranchPlayer,
  arrowOut: { value: boolean },
  followers: Array<(dt: number) => void>,
  aimTarget: THREE.Vector3 | null,
  stored: { value: boolean },
  shaft: { measure: (nock: THREE.Vector3, rest: THREE.Vector3) => boolean },
  ammo: KitAmmo,
): Promise<void> {
  const model = branch.model;
  const hand = model.getObjectByName(bone('mixamorig:LeftHand'));
  if (!hand) throw new Error('no left hand bone');
  const drawBone = model.getObjectByName(bone(DRAW_BONE));
  if (!drawBone) throw new Error('no right hand draw bone');
  const gltf = await loadGltf('/models/branch_bow.glb');
  const boneScale = restScale(branch, 'mixamorig:LeftHand');

  const handAnchor = new THREE.Object3D();
  handAnchor.name = 'bow_anchor';
  hand.add(handAnchor);
  const clipGroup = new THREE.Object3D();
  handAnchor.add(clipGroup);
  const tiltGroup = new THREE.Object3D();
  clipGroup.add(tiltGroup);
  // The bow and its string, together: in the hand they sit in the tilt group; stored, on the back.
  const bowBody = new THREE.Group();
  bowBody.name = 'bow_body';
  tiltGroup.add(bowBody);
  const bowRoot = gltf.scene;
  bowBody.add(bowRoot);
  handAnchor.position.set(
    BOW_OFFSET.x / boneScale,
    BOW_OFFSET.y / boneScale,
    BOW_OFFSET.z / boneScale,
  );
  handAnchor.rotation.set(
    THREE.MathUtils.degToRad(BOW_ROT_DEG.x),
    THREE.MathUtils.degToRad(BOW_ROT_DEG.y),
    THREE.MathUtils.degToRad(BOW_ROT_DEG.z),
  );
  bowRoot.scale.setScalar(BOW_SCALE / boneScale);

  const stringGroup = new THREE.Group();
  bowBody.add(stringGroup);
  const stringMaterial = new THREE.MeshStandardMaterial({
    color: 0x0a1a10,
    emissive: GREEN,
    emissiveIntensity: 1,
  });
  const stringGeometry = new THREE.CylinderGeometry(1, 1, 1, 8);
  const upperString = new THREE.Mesh(stringGeometry, stringMaterial);
  const lowerString = new THREE.Mesh(stringGeometry, stringMaterial);
  stringGroup.add(upperString, lowerString);
  const topLocal = new THREE.Vector3(STRING_TOP.x, STRING_TOP.y, STRING_TOP.z)
    .multiplyScalar(BOW_SCALE)
    .divideScalar(boneScale);
  const bottomLocal = new THREE.Vector3(STRING_BOTTOM.x, STRING_BOTTOM.y, STRING_BOTTOM.z)
    .multiplyScalar(BOW_SCALE)
    .divideScalar(boneScale);
  const radius = 0.004 / boneScale;

  // Bow glow: the bow's texture drives the green emissive, so lighter areas glow more.
  const bowMaterials: THREE.MeshStandardMaterial[] = [];
  bowRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (material instanceof THREE.MeshStandardMaterial) {
        material.emissive.setHex(GREEN);
        material.emissiveMap = material.map;
        material.emissiveIntensity = 0.3;
        material.needsUpdate = true;
        bowMaterials.push(material);
      }
    }
  });
  steamFor(ctx, [{ source: bowRoot, shown: () => true }], 0.3, 0.02, 0.1, followers);

  // The tilt turns the bow about the debug page's view axis, held in the model's own frame so the
  // bow keeps its approved angle as Branch turns. The debug camera looks from (0, 1.4, 4.5) at (0, 1, 0).
  const VIEW_IN_MODEL = new THREE.Vector3(0, -0.4, -4.5).normalize();
  const viewDir = new THREE.Vector3();
  const modelQuat = new THREE.Quaternion();
  const handWorld = new THREE.Quaternion();
  const axis = new THREE.Vector3();
  const tiltQuat = new THREE.Quaternion();
  // The back mount: the stored pose, measured once in the idle pose the debug page was set in.
  const backBone = model.getObjectByName(bone(BACK_BONE));
  if (!backBone) throw new Error(`no bone ${BACK_BONE}`);
  const backMount = new THREE.Object3D();
  backMount.name = 'bow_back_mount';
  backBone.add(backMount);
  {
    const refAnchor = new THREE.Object3D();
    hand.add(refAnchor);
    refAnchor.position.set(
      STORED_HAND_OFFSET.x / boneScale,
      STORED_HAND_OFFSET.y / boneScale,
      STORED_HAND_OFFSET.z / boneScale,
    );
    refAnchor.rotation.set(
      THREE.MathUtils.degToRad(STORED_HAND_ROT_DEG.x),
      THREE.MathUtils.degToRad(STORED_HAND_ROT_DEG.y),
      THREE.MathUtils.degToRad(STORED_HAND_ROT_DEG.z),
    );
    const refTilt = new THREE.Object3D();
    refAnchor.add(refTilt);
    model.updateMatrixWorld(true);
    const refWorld = refAnchor.getWorldQuaternion(new THREE.Quaternion());
    const view = VIEW_IN_MODEL.clone().applyQuaternion(
      model.getWorldQuaternion(new THREE.Quaternion()),
    );
    const refAxis = view.negate().applyQuaternion(refWorld.invert()).normalize();
    refTilt.quaternion.setFromAxisAngle(refAxis, THREE.MathUtils.degToRad(BOW_TILT_DEG));
    refAnchor.updateMatrixWorld(true);
    // Lay it flat: the bow's plane is its local XY (the string runs along Y, beside the limbs),
    // so its Z turns to the back's normal; its long axis keeps the diagonal, projected onto the back.
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const size = new THREE.Vector3();
    refTilt.matrixWorld.decompose(position, rotation, size);
    // The back's normal, measured from the posed skeleton: up is chest to neck, across is right
    // shoulder to left shoulder, and up x left points out of the back (as +Y x +X is -Z).
    const at = (name: string): THREE.Vector3 => {
      const node = model.getObjectByName(bone(name));
      if (!node) throw new Error(`no bone ${name}`);
      return node.getWorldPosition(new THREE.Vector3());
    };
    const chest = backBone.getWorldPosition(new THREE.Vector3());
    const spineUp = at('mixamorig:Neck').sub(chest).normalize();
    const left = at('mixamorig:LeftArm').sub(at('mixamorig:RightArm'));
    left.addScaledVector(spineUp, -left.dot(spineUp)).normalize();
    const back = new THREE.Vector3().crossVectors(spineUp, left).normalize();
    // The bow's measured axes (in its own frame) go to: long along the diagonal laid on the back,
    // normal along the back's normal. The rotation that does both sets the stored pose.
    const own = bowAxes(bowRoot, bowBody, [topLocal, bottomLocal]);
    const ownAcross = new THREE.Vector3().crossVectors(own.long, own.normal);
    const ownBasis = new THREE.Matrix4().makeBasis(ownAcross, own.long, own.normal);
    const long = own.long.clone().applyQuaternion(rotation);
    long.addScaledVector(back, -long.dot(back)).normalize();
    const normal =
      own.normal.clone().applyQuaternion(rotation).dot(back) >= 0
        ? back.clone()
        : back.clone().negate();
    const across = new THREE.Vector3().crossVectors(long, normal).normalize();
    const targetBasis = new THREE.Matrix4().makeBasis(across, long, normal);
    rotation.setFromRotationMatrix(targetBasis.multiply(ownBasis.transpose()));
    // The bow's centre, not its frame's origin, sits BACK_DEPTH behind the chest bone.
    const centre = own.centre.clone().multiply(size).applyQuaternion(rotation).add(position);
    position.addScaledVector(back, BACK_DEPTH - centre.sub(chest).dot(back));
    const flat = new THREE.Matrix4().compose(position, rotation, size);
    const local = new THREE.Matrix4().copy(backBone.matrixWorld).invert().multiply(flat);
    local.decompose(backMount.position, backMount.quaternion, backMount.scale);
    hand.remove(refAnchor);
  }

  /** True while the bow is in the hand: the swap point of equip and unequip, else not stored. */
  const inHand = (): boolean => {
    const name = branch.clipName;
    if (name === 'equip_bow') return branch.progress >= BOW_SWAP.equip_bow;
    if (name === 'unequip_bow') return branch.progress < BOW_SWAP.unequip_bow;
    return !stored.value;
  };
  followers.push(() => {
    const parent = inHand() ? tiltGroup : backMount;
    if (bowBody.parent !== parent) parent.add(bowBody);
    viewDir.copy(VIEW_IN_MODEL).applyQuaternion(model.getWorldQuaternion(modelQuat));
    clipGroup.getWorldQuaternion(handWorld);
    axis.copy(viewDir).negate().applyQuaternion(handWorld.invert());
    tiltQuat.setFromAxisAngle(axis.normalize(), THREE.MathUtils.degToRad(BOW_TILT_DEG));
    endingGrip(branch.clipName, branch.clipSeconds, tiltQuat);
    tiltGroup.quaternion.copy(tiltQuat);
    // On the back it keeps its place, until he falls on it.
    bowBody.position.set(0, 0, 0);
    bowBody.quaternion.identity();
    if (parent !== backMount) return;
    const lift = endingBack(branch.clipName, branch.clipSeconds, bowBody.quaternion);
    if (lift === 0) return;
    backMount.getWorldPosition(bowBody.position);
    bowBody.position.y += lift;
    backMount.worldToLocal(bowBody.position);
  });

  // The held arrow's line, nock to arrow rest, for the game's aim loop. The hand moves first, so the
  // tilt is refreshed from it before measuring.
  shaft.measure = (nock, rest) => {
    if (bowBody.parent !== tiltGroup) return false;
    clipGroup.getWorldQuaternion(handWorld);
    viewDir.copy(VIEW_IN_MODEL).applyQuaternion(model.getWorldQuaternion(modelQuat));
    axis.copy(viewDir).negate().applyQuaternion(handWorld.invert());
    tiltGroup.quaternion.setFromAxisAngle(axis.normalize(), THREE.MathUtils.degToRad(BOW_TILT_DEG));
    bowBody.updateWorldMatrix(true, false);
    drawBone.getWorldPosition(nock);
    rest
      .set(ARROW_REST.x, ARROW_REST.y, ARROW_REST.z)
      .multiplyScalar(BOW_SCALE)
      .divideScalar(boneScale);
    bowBody.localToWorld(rest);
    return true;
  };

  // Arrows and string.
  const heldArrow = buildArrow();
  heldArrow.visible = false;
  ctx.scene.add(heldArrow);
  const flyingArrow = buildArrow();
  flyingArrow.visible = false;
  ctx.scene.add(flyingArrow);
  steamFor(
    ctx,
    [{ source: heldArrow, shown: () => heldArrow.visible }],
    0.3,
    0.008,
    0.04,
    followers,
  );
  steamFor(
    ctx,
    [{ source: flyingArrow, shown: () => flyingArrow.visible }],
    0.3,
    0.008,
    0.04,
    followers,
    ARROW_TRAIL_LIFE,
  );

  const UP = new THREE.Vector3(0, 1, 0);
  const nockWorld = new THREE.Vector3();
  const nockLocal = new THREE.Vector3();
  const restWorld = new THREE.Vector3();
  const arrowDir = new THREE.Vector3();
  const boneQuat = new THREE.Quaternion();
  const flightVelocity = new THREE.Vector3();
  const arrowFrom = new THREE.Vector3();
  const arrowTip = new THREE.Vector3();
  let flightTime = 0;
  let launched = false;
  const flightSpeed = FLIGHT_SPEED;
  ammo.recall = () => {
    flyingArrow.visible = false;
    heldArrow.visible = false;
  };
  followers.push((dt) => {
    const name = branch.clipName;
    const progress = branch.progress;
    bowBody.updateWorldMatrix(true, true);
    const bowShown = bowBody.parent === tiltGroup;
    const pulled = bowShown && inSpan(PULL_WINDOWS[name], progress);
    const arrowSpan = ARROW_WINDOWS[name];
    const arrowShown = bowShown && inSpan(arrowSpan, progress);

    drawBone.getWorldPosition(nockWorld);
    if (pulled) {
      nockLocal.copy(nockWorld);
      bowBody.worldToLocal(nockLocal);
    } else {
      nockLocal.addVectors(topLocal, bottomLocal).multiplyScalar(0.5);
    }
    placeSegment(upperString, topLocal, nockLocal, radius);
    placeSegment(lowerString, nockLocal, bottomLocal, radius);

    // An arrow is on the string only if Branch has one; out of arrows, he draws an empty bow.
    const wasHeld = heldArrow.visible;
    heldArrow.visible = arrowShown && ammo.count > 0;
    heldArrow.scale.setScalar(1);
    if (heldArrow.visible) {
      if (pulled) {
        restWorld
          .set(ARROW_REST.x, ARROW_REST.y, ARROW_REST.z)
          .multiplyScalar(BOW_SCALE)
          .divideScalar(boneScale);
        bowBody.localToWorld(restWorld);
        arrowDir.subVectors(restWorld, nockWorld).normalize();
      } else {
        drawBone.getWorldQuaternion(boneQuat);
        arrowDir.copy(UP).applyQuaternion(boneQuat).normalize();
      }
      heldArrow.position.copy(nockWorld);
      heldArrow.quaternion.setFromUnitVectors(UP, arrowDir);
    }

    // Release: the arrow launches once, when the release clip passes its arrow window.
    if (arrowSpan && progress <= arrowSpan.until) launched = false;
    if (name === 'release' && arrowSpan && progress > arrowSpan.until && !launched && wasHeld) {
      launched = true;
      ammo.onLaunch();
      flyingArrow.position.copy(heldArrow.position);
      flyingArrow.scale.copy(heldArrow.scale);
      // The arrow flies at the reticle when the game gives one, otherwise along the held shaft.
      if (aimTarget) flightVelocity.subVectors(aimTarget, heldArrow.position).normalize();
      else flightVelocity.copy(UP).applyQuaternion(heldArrow.quaternion);
      flyingArrow.quaternion.setFromUnitVectors(UP, flightVelocity);
      flightVelocity.multiplyScalar(flightSpeed);
      flightTime = 0;
      flyingArrow.visible = true;
    }
    if (flyingArrow.visible) {
      flightTime += dt;
      arrowFrom.copy(flyingArrow.position);
      flyingArrow.position.addScaledVector(flightVelocity, dt);
      // The arrow's origin is its nock (tail). It flies along its own shaft, so everything the
      // shaft touches this step lies between the tail's old place and the tip's new one: that whole
      // line is tested, so the tip counts on time and a target swaying into the shaft is a hit.
      arrowTip
        .copy(flightVelocity)
        .normalize()
        .multiplyScalar(ARROW_TIP * flyingArrow.scale.y)
        .add(flyingArrow.position);
      if (ammo.onArrowStep(arrowFrom, arrowTip) || flightTime > FLIGHT_SECONDS) {
        flyingArrow.visible = false;
      }
    }
    arrowOut.value = heldArrow.visible;
  });
}

/**
 * Attaches the antlers, quiver and bow to a loaded Branch body. Each follower updates one
 * frame; the returned `update` runs them all.
 */
export async function attachBranchKit(
  ctx: KitContext,
  branch: BranchPlayer,
  aimTarget: THREE.Vector3 | null = null,
): Promise<{
  update(dt: number): void;
  setBowStored(stored: boolean): void;
  /** The held arrow's nock and rest points now; false while the bow is on the back. */
  shaft(nock: THREE.Vector3, rest: THREE.Vector3): boolean;
  /** How many arrows Branch has: the quiver shows them, less the one on the string. */
  setAmmo(count: number): void;
  /** The next `count` quiver slots to reappear pop in (respawn). */
  respawn(count: number): void;
  /** Called each time an arrow leaves the bow. */
  onLaunch(callback: () => void): void;
  /** Called every step a flying arrow moves with its path; return true when it hit something. */
  onArrowStep(callback: (from: THREE.Vector3, to: THREE.Vector3) => boolean): void;
  /** Takes away the arrow in the air and the one on the string (the game ended). */
  recall(): void;
}> {
  const followers: Array<(dt: number) => void> = [];
  const arrowOut = { value: false };
  const arrowLengthScale = { value: 1 };
  const stored = { value: false };
  const ammo: KitAmmo = {
    count: 5,
    pops: 0,
    onLaunch: () => undefined,
    onArrowStep: () => false,
    recall: () => undefined,
  };
  // Replaced by attachBow once the bow is on; until then there is no shaft to measure.
  const shaft: { measure: (nock: THREE.Vector3, rest: THREE.Vector3) => boolean } = {
    measure: () => false,
  };
  await attachAntlers(ctx, branch, followers);
  await attachQuiver(ctx, branch, arrowOut, followers, arrowLengthScale, ammo);
  await attachBow(ctx, branch, arrowOut, followers, aimTarget, stored, shaft, ammo);
  return {
    update(dt) {
      for (const follow of followers) follow(dt);
    },
    setBowStored(value) {
      stored.value = value;
    },
    shaft(nock, rest) {
      return shaft.measure(nock, rest);
    },
    setAmmo(count) {
      ammo.count = count;
    },
    respawn(count) {
      ammo.pops += count;
    },
    onLaunch(callback) {
      ammo.onLaunch = callback;
    },
    onArrowStep(callback) {
      ammo.onArrowStep = callback;
    },
    recall() {
      ammo.recall();
    },
  };
}
