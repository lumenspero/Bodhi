/**
 * Standalone debug page for the Branch player. Open /branch-clips.html in dev.
 * Loads public/models/branch_player.glb, lists every animation in it, and plays the
 * one picked. Death and victory play once and hold their last frame; the rest loop.
 * The antlers and quiver are attached to their bones. The antlers and both eyes have
 * green glow and particle sliders for tuning. Not part of the game build.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadGltf } from '../core/assets';
import { ArmSmoke, type ArmSmokeOptions } from '../fx/arm-smoke';
import { ARM_SMOKE, CAMERA, OTS_CAMERA } from '../game/config';
import { OtsRig } from '../camera/ots-rig';
import { applyOccluderDither, createOccluderUniforms } from '../fx/occluder-dither';

const MODEL_URL = '/models/branch_player.glb';
const GREEN = 0x3dff88;
const ONCE = new Set([
  'release',
  'victory',
  'equip_bow',
  'unequip_bow',
  'death_fwd',
  'death_back',
  'death_left',
  'death_right',
]);
const CROSSFADE_SECONDS = 0.2;

interface PartDef {
  name: string;
  url: string;
  bone: string;
}

const BOW_URL = '/models/branch_bow.glb';

interface BowOffset {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
}
const ZERO_OFFSET: BowOffset = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 };
/** Clips where the bow is not held, so it is hidden. */
const BOW_HIDDEN_CLIPS = new Set([
  'run_fwd',
  'run_back',
  'strafe_left',
  'strafe_right',
  'run_stop',
]);
/** Per-clip bow offsets in metres and degrees. Filled from the bow per clip section. */
const BOW_CLIP_OFFSETS: Record<string, BowOffset> = {};
/**
 * When the bow is shown during a clip, as a fraction of the clip (0 to 1). Equip pulls the
 * bow out late in the clip; unequip puts it away early. Other clips show it all the way.
 */
const BOW_WINDOWS: Record<string, { from: number; until: number }> = {
  equip_bow: { from: 0.35, until: 1 },
  unequip_bow: { from: 0, until: 0.6 },
};

const PARTS: PartDef[] = [
  { name: 'antlers', url: '/models/branch_antlers_rest.glb', bone: 'mixamorig:Head' },
  { name: 'quiver', url: '/models/branch_quiver_rest.glb', bone: 'mixamorig:Hips' },
];

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const canvas = requireElement<HTMLCanvasElement>('view');
const status = requireElement<HTMLDivElement>('status');
const clipList = requireElement<HTMLElement>('clips');
const replayButton = requireElement<HTMLButtonElement>('replay');
const partsPanel = requireElement<HTMLElement>('parts');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050507);

const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
camera.position.set(0, 1.4, 4.5);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 1.0, 0);
controls.update();

scene.add(new THREE.HemisphereLight(0xffffff, 0x303040, 1.2));
const key = new THREE.DirectionalLight(0xffffff, 2);
key.position.set(2, 4, 3);
scene.add(key);
scene.add(new THREE.GridHelper(10, 20, 0x335566, 0x1a2a33));

function resize(): void {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
let mixer: THREE.AnimationMixer | null = null;
let current: THREE.AnimationAction | null = null;
let currentName = '';
const buttons = new Map<string, HTMLButtonElement>();

interface Span {
  from: number;
  until: number;
}
const AIM_CLIPS = ['aim_hold', 'aim_walk_fwd', 'aim_walk_back', 'aim_walk_left', 'aim_walk_right'];
/** When the right hand pulls the string, as a fraction of each clip. Elsewhere it rests straight. */
const PULL_WINDOWS: Record<string, Span> = {
  nock_draw: { from: 0.55, until: 1 },
  release: { from: 0, until: 0.12 },
  ...Object.fromEntries(AIM_CLIPS.map((name) => [name, { from: 0, until: 1 }])),
};
/** When the held arrow is shown. In release, the arrow launches when its window ends. */
const ARROW_WINDOWS: Record<string, Span> = {
  nock_draw: { from: 0.15, until: 1 },
  release: { from: 0, until: 0.12 },
  ...Object.fromEntries(AIM_CLIPS.map((name) => [name, { from: 0, until: 1 }])),
};

function inSpan(span: Span | undefined, progress: number): boolean {
  return span !== undefined && progress >= span.from && progress <= span.until;
}

function clipProgress(): number {
  if (!current) return 0;
  const duration = current.getClip().duration;
  return duration > 0 ? Math.min(1, current.time / duration) : 0;
}

/** Arrow length as a scale of ARROW_LENGTH, shared by the held and quiver arrows. Fitted to the quiver. */
let arrowLengthScale = 1;
// The held and flying arrows' length. Separate from the quiver fit, which sets arrowLengthScale.
let heldArrowLength = 1;

/** True while an arrow is out of the quiver (held or flying), so one quiver arrow hides. */
let arrowOut = false;

const ARROW_LENGTH = 0.75;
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
/** A placeholder arrow in metres: nock at the origin, tip along +Y. Replaced by BP0.7 arrows. */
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

/** Loaded part scenes by name, so the quiver arrows can be placed in the quiver. */
const partScenes = new Map<string, THREE.Object3D>();

/** Each follower moves its emitters each frame. */
const followers: Array<(dt: number) => void> = [];

function setPressed(name: string): void {
  for (const [clipName, button] of buttons) {
    button.setAttribute('aria-pressed', String(clipName === name));
  }
}

function play(name: string, clips: Map<string, THREE.AnimationClip>): void {
  const clip = clips.get(name);
  if (!clip || !mixer) return;
  const next = mixer.clipAction(clip);
  next.reset();
  if (ONCE.has(name)) {
    next.setLoop(THREE.LoopOnce, 1);
    next.clampWhenFinished = true;
  } else {
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = false;
  }
  next.play();
  if (current && current !== next) {
    current.crossFadeTo(next, CROSSFADE_SECONDS, false);
  }
  current = next;
  currentName = name;
  setPressed(name);
  status.textContent = `${name}\n${clip.duration.toFixed(2)} s  ${ONCE.has(name) ? 'once' : 'loop'}`;
}

function addSlider(
  parent: HTMLElement,
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  onInput: (v: number) => void,
): void {
  const row = document.createElement('label');
  const text = document.createElement('span');
  text.textContent = `${label} ${value}`;
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.style.width = '100%';
  input.addEventListener('input', () => {
    const v = Number(input.value);
    text.textContent = `${label} ${v}`;
    onInput(v);
  });
  row.append(text, input);
  parent.append(row);
}

/** three.js strips ':' and similar characters from node names when it loads a GLB. */
function glbNodeName(name: string): string {
  return name.replace(/\s/g, '_').replace(/[[\].:/]/g, '');
}

/** Position and rotation sliders for an anchor under a bone. Position is in metres. */
function transformSliders(
  section: HTMLElement,
  anchor: THREE.Object3D,
  boneScale: number,
  start: { x: number; y: number; z: number },
  rot: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 },
): void {
  anchor.rotation.set(
    THREE.MathUtils.degToRad(rot.x),
    THREE.MathUtils.degToRad(rot.y),
    THREE.MathUtils.degToRad(rot.z),
  );
  anchor.position.set(start.x / boneScale, start.y / boneScale, start.z / boneScale);
  addSlider(
    section,
    'x (m)',
    -1.5,
    1.5,
    0.005,
    start.x,
    (v) => (anchor.position.x = v / boneScale),
  );
  addSlider(
    section,
    'y (m)',
    -1.5,
    1.5,
    0.005,
    start.y,
    (v) => (anchor.position.y = v / boneScale),
  );
  addSlider(
    section,
    'z (m)',
    -1.5,
    1.5,
    0.005,
    start.z,
    (v) => (anchor.position.z = v / boneScale),
  );
  addSlider(
    section,
    'rot x (deg)',
    -180,
    180,
    1,
    rot.x,
    (v) => (anchor.rotation.x = THREE.MathUtils.degToRad(v)),
  );
  addSlider(
    section,
    'rot y (deg)',
    -180,
    180,
    1,
    rot.y,
    (v) => (anchor.rotation.y = THREE.MathUtils.degToRad(v)),
  );
  addSlider(
    section,
    'rot z (deg)',
    -180,
    180,
    1,
    rot.z,
    (v) => (anchor.rotation.z = THREE.MathUtils.degToRad(v)),
  );
}

function section(title: string): HTMLDivElement {
  const div = document.createElement('div');
  const heading = document.createElement('div');
  heading.textContent = title;
  div.append(heading);
  partsPanel.append(div);
  return div;
}

/** A steam source: the object steam launches from, and whether it is shown right now. */
interface SteamSource {
  source: THREE.Object3D;
  shown: () => boolean;
}

/**
 * Bodhi's arm steam in the green glow colour, launched from each source's surface. Each source
 * gets its own steam, so a hidden source makes none. The sliders apply to all of them.
 */
function addSteam(
  sources: SteamSource[],
  panel: HTMLElement,
  start: { amount: number; size: number; endSize: number },
): void {
  const options: ArmSmokeOptions = {
    ...ARM_SMOKE,
    colour: GREEN,
    size: start.size,
    endSize: start.endSize,
  };
  let amount = start.amount;
  const steams = sources.map(({ source, shown }) => {
    const steam = new ArmSmoke([source], options, Math.random);
    steam.setBrightness(0.6);
    scene.add(steam.points);
    followers.push((dt) => {
      steam.setAmount(shown() ? amount : 0);
      steam.setViewport(renderer.domElement.height, camera.fov);
      steam.update(dt);
    });
    return steam;
  });
  addSlider(panel, 'steam amount', 0, 1, 0.01, start.amount, (v) => (amount = v));
  addSlider(panel, 'steam brightness', 0, 3, 0.05, 0.6, (v) => {
    for (const steam of steams) steam.setBrightness(v);
  });
  addSlider(panel, 'steam size (m)', 0.001, 0.1, 0.001, options.size, (v) => (options.size = v));
  addSlider(
    panel,
    'steam end size (m)',
    0.005,
    0.4,
    0.005,
    options.endSize,
    (v) => (options.endSize = v),
  );
  addSlider(panel, 'steam speed (m/s)', 0, 0.5, 0.005, options.speed, (v) => (options.speed = v));
  addSlider(
    panel,
    'steam buoyancy',
    0,
    0.5,
    0.005,
    options.buoyancy,
    (v) => (options.buoyancy = v),
  );
  addSlider(panel, 'steam flow', 0, 0.5, 0.005, options.flow, (v) => (options.flow = v));
  addSlider(panel, 'steam opacity', 0, 1, 0.01, options.opacity, (v) => (options.opacity = v));
}

/** Attaches a part's GLB to its bone, keeping the rest-pose world transform. */
async function attachPart(model: THREE.Object3D, def: PartDef): Promise<void> {
  const bone = model.getObjectByName(glbNodeName(def.bone));
  if (!bone) throw new Error(`no bone ${glbNodeName(def.bone)} in ${MODEL_URL}`);
  const gltf = await loadGltf(def.url);
  partScenes.set(def.name, gltf.scene);
  const boneScale = bone.getWorldScale(new THREE.Vector3()).x;

  const anchor = new THREE.Object3D();
  anchor.name = `${def.name}_anchor`;
  bone.add(anchor);
  scene.updateMatrixWorld(true);
  anchor.attach(gltf.scene);

  // Only the antlers take the green glow. Other parts keep their original materials.
  const glowMaterials: THREE.MeshStandardMaterial[] = [];
  if (def.name === 'antlers') {
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        if (material instanceof THREE.MeshStandardMaterial) {
          material.emissive.setHex(GREEN);
          material.emissiveIntensity = 0.3;
          glowMaterials.push(material);
        }
      }
    });
  }

  const panel = section(def.name);
  const startY = def.name === 'antlers' ? -0.94 : -0.925;
  transformSliders(panel, anchor, boneScale, { x: 0, y: startY, z: 0 });
  if (def.name === 'antlers') {
    addSlider(panel, 'glow', 0, 5, 0.05, 0.3, (v) => {
      for (const material of glowMaterials) material.emissiveIntensity = v;
    });
    addSteam([{ source: gltf.scene, shown: () => true }], panel, {
      amount: 0.3,
      size: 0.02,
      endSize: 0.1,
    });
  }
  scene.updateMatrixWorld(true);
}

/**
 * Five arrows resting inside the quiver, tips down. The quiver's long axis, length and radius
 * are measured from its vertices, so the arrows follow its tilt, stay inside its walls and rest
 * their tips on its floor. The sliders are offsets on top of that fit. One arrow hides while
 * an arrow is drawn.
 */
function setupQuiverArrows(quiverScene: THREE.Object3D): void {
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

  // Long axis: principal component of the vertices (power iteration on the covariance).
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
  if (axis.y < 0) axis.negate(); // point toward the opening, which is up in the rest pose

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
  // Median distance from the axis approximates the wall; stay well inside it.
  const wallRadius = radii[Math.floor(radii.length / 2)] ?? 0.05;
  const innerRadius = Math.max(0, wallRadius * 0.55 - 0.012);
  const floor = centroid.clone().addScaledVector(axis, low + 0.03);
  const along = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    axis.clone().negate(),
  );

  // Fitted frame: origin on the quiver floor, +Y along the arrows (tip direction, down the quiver).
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
  // Fit the arrows so the nocks sit about 12 cm above the opening.
  const fullLength = ARROW_LENGTH + 0.05;
  arrowLengthScale = THREE.MathUtils.clamp((insideLength + 0.12) / fullLength, 0.4, 1);

  // Gravity in the fit frame. The quiver scene's frame is the rest pose (Y up).
  const gravity = new THREE.Vector3(0, -1, 0).applyQuaternion(along.clone().invert());
  const downhill = Math.atan2(gravity.z, gravity.x);

  // Fixed per-arrow variation, so each reads as its own arrow.
  const variation = arrows.map((_, i) => ({
    tipAngle: (i * Math.PI * 2) / arrows.length + 0.4 * Math.sin(i * 12.9898),
    tipRadius: 0.35 + 0.3 * Math.abs(Math.sin(i * 78.233)),
    wallSpread: (i - (arrows.length - 1) / 2) / ((arrows.length - 1) / 2),
    lean: 0.75 + 0.25 * Math.abs(Math.sin(i * 39.425)),
    roll: i * 2.4 + 0.7 * Math.sin(i * 4.1),
  }));

  const adjust = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 };
  let spreadDeg = 70;
  let leanAmount = 1;
  const Y = new THREE.Vector3(0, 1, 0);
  const tip = new THREE.Vector3();
  const rest = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const roll = new THREE.Quaternion();
  const layout = (): void => {
    group.position.set(adjust.x, adjust.y, adjust.z);
    group.rotation.set(
      THREE.MathUtils.degToRad(adjust.rx),
      THREE.MathUtils.degToRad(adjust.ry),
      THREE.MathUtils.degToRad(adjust.rz),
    );
    const length = fullLength * arrowLengthScale;
    const wall = Math.max(0, innerRadius);
    arrows.forEach((arrow, i) => {
      const v = variation[i];
      if (!v) return;
      // Tip rests on the floor, spread around the middle.
      tip.set(
        Math.cos(v.tipAngle) * wall * v.tipRadius,
        0,
        Math.sin(v.tipAngle) * wall * v.tipRadius,
      );
      // The shaft leans downhill against the wall at the opening, spread along the wall.
      const wallAngle = downhill + THREE.MathUtils.degToRad(spreadDeg) * v.wallSpread;
      const reach = wall * THREE.MathUtils.clamp(v.lean * leanAmount, 0, 1);
      rest.set(Math.cos(wallAngle) * reach, -insideLength, Math.sin(wallAngle) * reach);
      dir.subVectors(tip, rest).normalize(); // nock to tip, down the quiver
      arrow.scale.setScalar(arrowLengthScale);
      arrow.position.copy(tip).addScaledVector(dir, -length);
      arrow.quaternion.setFromUnitVectors(Y, dir).multiply(roll.setFromAxisAngle(Y, v.roll));
    });
  };
  layout();
  const spare = arrows[0];
  let lastScale = arrowLengthScale;
  followers.push(() => {
    if (spare) spare.visible = !arrowOut;
    if (arrowLengthScale !== lastScale) {
      lastScale = arrowLengthScale;
      layout();
    }
  });

  const panel = section('quiver arrows');
  const info = document.createElement('div');
  info.style.font = '11px monospace';
  info.textContent = `quiver ${quiverLength.toFixed(2)} m long, inner radius ${innerRadius.toFixed(3)} m`;
  panel.append(info);
  addSteam(
    arrows.map((arrow) => ({ source: arrow, shown: () => arrow.visible })),
    panel,
    { amount: 0.1, size: 0.008, endSize: 0.04 },
  );
  addSlider(panel, 'offset x (m)', -0.2, 0.2, 0.002, 0, (v) => {
    adjust.x = v;
    layout();
  });
  addSlider(panel, 'offset along (m)', -0.3, 0.3, 0.002, 0, (v) => {
    adjust.y = v;
    layout();
  });
  addSlider(panel, 'offset z (m)', -0.2, 0.2, 0.002, 0, (v) => {
    adjust.z = v;
    layout();
  });
  addSlider(panel, 'rot x (deg)', -45, 45, 1, 0, (v) => {
    adjust.rx = v;
    layout();
  });
  addSlider(panel, 'rot y (deg)', -180, 180, 1, 0, (v) => {
    adjust.ry = v;
    layout();
  });
  addSlider(panel, 'rot z (deg)', -45, 45, 1, 0, (v) => {
    adjust.rz = v;
    layout();
  });
  addSlider(panel, 'spread along wall (deg)', 0, 180, 1, spreadDeg, (v) => {
    spreadDeg = v;
    layout();
  });
  addSlider(panel, 'lean', 0, 1, 0.01, leanAmount, (v) => {
    leanAmount = v;
    layout();
  });
  addSlider(
    panel,
    'arrow length scale',
    0.4,
    1.5,
    0.01,
    Math.round(arrowLengthScale * 100) / 100,
    (v) => {
      arrowLengthScale = v;
    },
  );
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
 * Bow held in the left hand, with a green string drawn between two tips. The hand anchor
 * holds the bow's position and rotation; the string tips and radius are in metres from the hand.
 */
async function attachBow(model: THREE.Object3D, clipNames: string[]): Promise<void> {
  const hand = model.getObjectByName(glbNodeName('mixamorig:LeftHand'));
  if (!hand) throw new Error('no left hand bone');
  const boneScale = hand.getWorldScale(new THREE.Vector3()).x;
  const gltf = await loadGltf(BOW_URL);

  let bowScaleValue = 0.8;
  const handAnchor = new THREE.Object3D();
  handAnchor.name = 'bow_anchor';
  hand.add(handAnchor);

  // The tilt group sits under the hand anchor, so the tilt turns the bow around the grip.
  const clipGroup = new THREE.Object3D();
  clipGroup.name = 'bow_clip';
  handAnchor.add(clipGroup);
  const tiltGroup = new THREE.Object3D();
  tiltGroup.name = 'bow_tilt';
  clipGroup.add(tiltGroup);

  // The bow file is in metres; the hand bone's world scale is 0.01, so compensate.
  const bowRoot = gltf.scene;
  tiltGroup.add(bowRoot);
  bowRoot.scale.setScalar(bowScaleValue / boneScale);

  const stringGroup = new THREE.Group();
  stringGroup.name = 'bow_string';
  tiltGroup.add(stringGroup);
  const stringMaterial = new THREE.MeshStandardMaterial({
    color: 0x0a1a10,
    emissive: GREEN,
    emissiveIntensity: 1,
  });
  // Two segments meet at the nock point: the string's middle at rest, the right hand when drawn.
  const stringGeometry = new THREE.CylinderGeometry(1, 1, 1, 8);
  const upperString = new THREE.Mesh(stringGeometry, stringMaterial);
  const lowerString = new THREE.Mesh(stringGeometry, stringMaterial);
  stringGroup.add(upperString, lowerString);

  // Measured from the bow's string_top and string_bottom vertex groups (Blender Z-up,
  // converted to glTF Y-up: x stays, Blender z becomes y, Blender y becomes -z).
  const tops = { top: { x: 0.185, y: 0.733, z: 0 }, bottom: { x: 0.185, y: -0.662, z: 0 } };
  let radiusMetres = 0.004;
  // String tips in the tilt group's frame. They follow the bow's scale, so they stay on the
  // bow's connection points. The segments are placed each frame, since the nock point moves.
  const topLocal = new THREE.Vector3();
  const bottomLocal = new THREE.Vector3();
  const update = (): void => {
    topLocal
      .set(tops.top.x, tops.top.y, tops.top.z)
      .multiplyScalar(bowScaleValue)
      .divideScalar(boneScale);
    bottomLocal
      .set(tops.bottom.x, tops.bottom.y, tops.bottom.z)
      .multiplyScalar(bowScaleValue)
      .divideScalar(boneScale);
  };
  update();

  const panel = section('bow');
  transformSliders(
    panel,
    handAnchor,
    boneScale,
    { x: -0.06, y: 0.07, z: 0.01 },
    { x: -90, y: 90, z: 8 },
  );
  addSlider(panel, 'bow scale', 0.2, 3, 0.05, bowScaleValue, (v) => {
    bowScaleValue = v;
    bowRoot.scale.setScalar(v / boneScale);
    update();
  });
  addSlider(panel, 'string top x (m)', -1.5, 1.5, 0.005, tops.top.x, (v) => {
    tops.top.x = v;
    update();
  });
  addSlider(panel, 'string top y (m)', -1.5, 1.5, 0.005, tops.top.y, (v) => {
    tops.top.y = v;
    update();
  });
  addSlider(panel, 'string top z (m)', -1.5, 1.5, 0.005, tops.top.z, (v) => {
    tops.top.z = v;
    update();
  });
  addSlider(panel, 'string bottom x (m)', -1.5, 1.5, 0.005, tops.bottom.x, (v) => {
    tops.bottom.x = v;
    update();
  });
  addSlider(panel, 'string bottom y (m)', -1.5, 1.5, 0.005, tops.bottom.y, (v) => {
    tops.bottom.y = v;
    update();
  });
  addSlider(panel, 'string bottom z (m)', -1.5, 1.5, 0.005, tops.bottom.z, (v) => {
    tops.bottom.z = v;
    update();
  });
  addSlider(panel, 'string thickness (m)', 0.001, 0.03, 0.001, radiusMetres, (v) => {
    radiusMetres = v;
    update();
  });
  addSlider(panel, 'string glow', 0, 5, 0.05, 1, (v) => (stringMaterial.emissiveIntensity = v));

  // Tilt turns the bow around the view direction, so positive is counter-clockwise as the
  // camera sees it. It follows the hand each frame, so it holds through the aim clips.
  let tiltDeg = 55;
  // The view axis is taken once, at load. Recalculating it from the camera made the bow
  // turn as the camera orbited, so only the hand moves the bow now.
  const viewDir = new THREE.Vector3();
  camera.getWorldDirection(viewDir);
  const handWorld = new THREE.Quaternion();
  const axis = new THREE.Vector3();
  addSlider(panel, 'tilt (deg, view axis)', -180, 180, 1, tiltDeg, (v) => (tiltDeg = v));
  // Per-clip offset and visibility. The offset applies while that clip plays.
  followers.push(() => {
    const progress = current ? current.time / current.getClip().duration : 0;
    const span = BOW_WINDOWS[currentName] ?? { from: 0, until: 1 };
    tiltGroup.visible =
      !BOW_HIDDEN_CLIPS.has(currentName) && progress >= span.from && progress <= span.until;
    const off = BOW_CLIP_OFFSETS[currentName] ?? ZERO_OFFSET;
    clipGroup.position.set(off.x / boneScale, off.y / boneScale, off.z / boneScale);
    clipGroup.rotation.set(
      THREE.MathUtils.degToRad(off.rx),
      THREE.MathUtils.degToRad(off.ry),
      THREE.MathUtils.degToRad(off.rz),
    );
    clipGroup.getWorldQuaternion(handWorld);
    // Rotation is applied in the clip group's frame, so take the toward-camera axis into it.
    axis.copy(viewDir).negate().applyQuaternion(handWorld.invert());
    tiltGroup.quaternion.setFromAxisAngle(axis.normalize(), THREE.MathUtils.degToRad(tiltDeg));
  });

  addSteam([{ source: bowRoot, shown: () => tiltGroup.visible }], panel, {
    amount: 0.3,
    size: 0.02,
    endSize: 0.1,
  });

  // Bow glow. The bow's texture drives the green emissive, so lighter areas glow more.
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
  addSlider(panel, 'bow glow', 0, 5, 0.05, 0.3, (v) => {
    for (const material of bowMaterials) material.emissiveIntensity = v;
  });

  // The string is drawn by a right-hand bone; pick which one in the arrow section.
  const drawBones = new Map<string, THREE.Object3D>();
  for (const name of [
    'mixamorig:RightHandIndex2',
    'mixamorig:RightHandMiddle2',
    'mixamorig:RightHandIndex1',
    'mixamorig:RightHand',
  ]) {
    const bone = model.getObjectByName(glbNodeName(name));
    if (bone) drawBones.set(name, bone);
  }
  const firstDrawBone = drawBones.values().next().value;
  if (!firstDrawBone) throw new Error('no right hand bones for the string draw');
  let drawBone: THREE.Object3D = firstDrawBone;
  // The shaft passes through this point. z is offset from the bow's centre plane so the arrow
  // rests on the riser instead of cutting through it. Flip the sign if it lands on the wrong side.
  const arrowRest = { x: 0.02, y: 0.04, z: 0.02 };
  let flightSpeed = 40;

  // The arrows live in world space (metres), so they don't inherit the bones' 0.01 scale.
  const heldArrow = buildArrow();
  heldArrow.visible = false;
  scene.add(heldArrow);
  const flyingArrow = buildArrow();
  flyingArrow.visible = false;
  scene.add(flyingArrow);

  const UP = new THREE.Vector3(0, 1, 0);
  const nockWorld = new THREE.Vector3();
  const nockLocal = new THREE.Vector3();
  const restWorld = new THREE.Vector3();
  const arrowDir = new THREE.Vector3();
  const boneQuat = new THREE.Quaternion();
  const flightVelocity = new THREE.Vector3();
  let flightTime = 0;
  let launched = false;

  followers.push((dt) => {
    const progress = clipProgress();
    tiltGroup.updateWorldMatrix(true, true);
    const bowShown = tiltGroup.visible;
    const pulled = bowShown && inSpan(PULL_WINDOWS[currentName], progress);
    const arrowSpan = ARROW_WINDOWS[currentName];
    const arrowShown = bowShown && inSpan(arrowSpan, progress);

    // String: straight through its middle at rest, bent to the draw bone while pulled.
    drawBone.getWorldPosition(nockWorld);
    if (pulled) {
      nockLocal.copy(nockWorld);
      tiltGroup.worldToLocal(nockLocal);
    } else {
      nockLocal.addVectors(topLocal, bottomLocal).multiplyScalar(0.5);
    }
    const radius = radiusMetres / boneScale;
    placeSegment(upperString, topLocal, nockLocal, radius);
    placeSegment(lowerString, nockLocal, bottomLocal, radius);

    // Held arrow: nock on the draw bone. Drawn, it points at the arrow rest on the bow;
    // otherwise it lies along the draw bone, as when it comes out of the quiver.
    heldArrow.visible = arrowShown;
    heldArrow.scale.setScalar(heldArrowLength);
    if (arrowShown) {
      if (pulled) {
        restWorld
          .set(arrowRest.x, arrowRest.y, arrowRest.z)
          .multiplyScalar(bowScaleValue)
          .divideScalar(boneScale);
        tiltGroup.localToWorld(restWorld);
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
    if (currentName === 'release' && arrowSpan && progress > arrowSpan.until && !launched) {
      launched = true;
      flyingArrow.position.copy(heldArrow.position);
      flyingArrow.quaternion.copy(heldArrow.quaternion);
      flyingArrow.scale.copy(heldArrow.scale);
      flightVelocity.copy(UP).applyQuaternion(heldArrow.quaternion).multiplyScalar(flightSpeed);
      flightTime = 0;
      flyingArrow.visible = true;
    }
    if (flyingArrow.visible) {
      flightTime += dt;
      flyingArrow.position.addScaledVector(flightVelocity, dt);
      if (flightTime > 1.5) flyingArrow.visible = false;
    }
    arrowOut = heldArrow.visible || flyingArrow.visible;
  });

  const arrowPanel = section('arrow');
  const boneLabel = document.createElement('label');
  boneLabel.textContent = 'draw bone ';
  const bonePicker = document.createElement('select');
  for (const name of drawBones.keys()) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name.replace('mixamorig:', '');
    bonePicker.append(option);
  }
  bonePicker.addEventListener('change', () => {
    drawBone = drawBones.get(bonePicker.value) ?? drawBone;
  });
  boneLabel.append(bonePicker);
  arrowPanel.append(boneLabel);
  addSlider(arrowPanel, 'arrow glow', 0, 5, 0.05, ARROW_MATERIAL.emissiveIntensity, (v) => {
    ARROW_MATERIAL.emissiveIntensity = v;
    FLETCH_MATERIAL.emissiveIntensity = v * 1.5;
  });
  addSlider(
    arrowPanel,
    'held arrow length',
    0.4,
    1.5,
    0.01,
    heldArrowLength,
    (v) => (heldArrowLength = v),
  );
  addSlider(arrowPanel, 'rest x (m, bow)', -0.3, 0.3, 0.005, arrowRest.x, (v) => (arrowRest.x = v));
  addSlider(arrowPanel, 'rest y (m, bow)', -0.3, 0.3, 0.005, arrowRest.y, (v) => (arrowRest.y = v));
  addSlider(arrowPanel, 'rest z (m, bow)', -0.3, 0.3, 0.005, arrowRest.z, (v) => (arrowRest.z = v));
  addSlider(arrowPanel, 'flight speed (m/s)', 5, 80, 1, flightSpeed, (v) => (flightSpeed = v));
  addSteam(
    [
      { source: heldArrow, shown: () => heldArrow.visible },
      { source: flyingArrow, shown: () => flyingArrow.visible },
    ],
    arrowPanel,
    { amount: 0.3, size: 0.008, endSize: 0.04 },
  );

  // Pull and arrow windows per clip, as fractions of the clip.
  const timingPanel = section('string & arrow timing');
  const timingPicker = document.createElement('select');
  for (const name of clipNames) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    timingPicker.append(option);
  }
  timingPanel.append(timingPicker);
  const timingRows: Array<{
    table: Record<string, Span>;
    key: keyof Span;
    label: string;
    input: HTMLInputElement;
    text: HTMLSpanElement;
  }> = [];
  const spanOf = (table: Record<string, Span>, name: string): Span => {
    if (!table[name]) table[name] = { from: 0, until: 0 };
    return table[name];
  };
  const addTimingRow = (table: Record<string, Span>, key: keyof Span, label: string): void => {
    const row = document.createElement('label');
    const text = document.createElement('span');
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.01';
    input.style.width = '100%';
    input.addEventListener('input', () => {
      const v = Number(input.value);
      spanOf(table, timingPicker.value)[key] = v;
      text.textContent = `${label} ${v}`;
    });
    row.append(text, input);
    timingPanel.append(row);
    timingRows.push({ table, key, label, input, text });
  };
  addTimingRow(PULL_WINDOWS, 'from', 'pull from');
  addTimingRow(PULL_WINDOWS, 'until', 'pull until');
  addTimingRow(ARROW_WINDOWS, 'from', 'arrow from');
  addTimingRow(ARROW_WINDOWS, 'until', 'arrow until');
  const refreshTiming = (): void => {
    for (const row of timingRows) {
      const value = row.table[timingPicker.value]?.[row.key] ?? 0;
      row.input.value = String(value);
      row.text.textContent = `${row.label} ${value}`;
    }
  };
  timingPicker.addEventListener('change', refreshTiming);
  refreshTiming();
  const timingOutput = document.createElement('textarea');
  timingOutput.rows = 6;
  timingOutput.style.width = '100%';
  timingOutput.style.font = '11px monospace';
  const showTiming = document.createElement('button');
  showTiming.type = 'button';
  showTiming.textContent = 'show timing';
  showTiming.addEventListener('click', () => {
    timingOutput.value = JSON.stringify({ pull: PULL_WINDOWS, arrow: ARROW_WINDOWS }, null, 2);
  });
  timingPanel.append(showTiming, timingOutput);

  // Editor for the per-clip offsets. Play the clip you pick to see its offset applied.
  const editPanel = section('bow per clip');
  const picker = document.createElement('select');
  for (const name of clipNames) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    picker.append(option);
  }
  editPanel.append(picker);
  const editors: Array<{
    key: keyof BowOffset;
    label: string;
    input: HTMLInputElement;
    text: HTMLSpanElement;
  }> = [];
  const offsetFor = (name: string): BowOffset => {
    if (!BOW_CLIP_OFFSETS[name]) BOW_CLIP_OFFSETS[name] = { ...ZERO_OFFSET };
    return BOW_CLIP_OFFSETS[name];
  };
  const addEditor = (
    key: keyof BowOffset,
    label: string,
    min: number,
    max: number,
    step: number,
  ): void => {
    const row = document.createElement('label');
    const text = document.createElement('span');
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.style.width = '100%';
    input.addEventListener('input', () => {
      const v = Number(input.value);
      offsetFor(picker.value)[key] = v;
      text.textContent = `${label} ${v}`;
    });
    row.append(text, input);
    editPanel.append(row);
    editors.push({ key, label, input, text });
  };
  addEditor('x', 'x (m)', -1.5, 1.5, 0.005);
  addEditor('y', 'y (m)', -1.5, 1.5, 0.005);
  addEditor('z', 'z (m)', -1.5, 1.5, 0.005);
  addEditor('rx', 'rot x (deg)', -180, 180, 1);
  addEditor('ry', 'rot y (deg)', -180, 180, 1);
  addEditor('rz', 'rot z (deg)', -180, 180, 1);
  const windowEditors: Array<{
    key: 'from' | 'until';
    label: string;
    input: HTMLInputElement;
    text: HTMLSpanElement;
  }> = [];
  const addWindowEditor = (key: 'from' | 'until', label: string): void => {
    const row = document.createElement('label');
    const text = document.createElement('span');
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.01';
    input.style.width = '100%';
    input.addEventListener('input', () => {
      const v = Number(input.value);
      windowFor(picker.value)[key] = v;
      text.textContent = `${label} ${v}`;
    });
    row.append(text, input);
    editPanel.append(row);
    windowEditors.push({ key, label, input, text });
  };
  const windowFor = (name: string): { from: number; until: number } => {
    if (!BOW_WINDOWS[name]) BOW_WINDOWS[name] = { from: 0, until: 1 };
    return BOW_WINDOWS[name];
  };
  addWindowEditor('from', 'show from');
  addWindowEditor('until', 'show until');
  const refreshEditors = (): void => {
    const off = offsetFor(picker.value);
    for (const ed of editors) {
      ed.input.value = String(off[ed.key]);
      ed.text.textContent = `${ed.label} ${off[ed.key]}`;
    }
    const win = windowFor(picker.value);
    for (const ed of windowEditors) {
      ed.input.value = String(win[ed.key]);
      ed.text.textContent = `${ed.label} ${win[ed.key]}`;
    }
  };
  picker.addEventListener('change', refreshEditors);
  refreshEditors();

  const output = document.createElement('textarea');
  output.rows = 8;
  output.style.width = '100%';
  output.style.font = '11px monospace';
  const show = document.createElement('button');
  show.type = 'button';
  show.textContent = 'show offsets';
  show.addEventListener('click', () => {
    output.value = JSON.stringify(BOW_CLIP_OFFSETS, null, 2);
  });
  editPanel.append(show, output);
}

let paused = false;
let scrub: HTMLInputElement | null = null;

/** Pause and a timeline slider, so a clip such as aim_hold can be frozen while tuning. */
function buildPlayback(): void {
  const panel = section('playback');
  const label = document.createElement('label');
  const pause = document.createElement('input');
  pause.type = 'checkbox';
  pause.addEventListener('change', () => {
    paused = pause.checked;
  });
  label.append(pause, ' pause');
  panel.append(label);

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '1';
  slider.step = '0.001';
  slider.value = '0';
  slider.style.width = '100%';
  slider.addEventListener('input', () => {
    if (!current || !mixer) return;
    current.time = Number(slider.value) * current.getClip().duration;
    mixer.update(0);
  });
  panel.append(slider);
  scrub = slider;
}

async function init(): Promise<void> {
  try {
    const gltf = await loadGltf(MODEL_URL);
    const model = gltf.scene;
    scene.add(model);
    playerHips = model.getObjectByName(glbNodeName('mixamorig:Hips')) ?? null;
    buildCameraControls();
    mixer = new THREE.AnimationMixer(model);

    const clips = new Map<string, THREE.AnimationClip>();
    for (const clip of gltf.animations) {
      clips.set(clip.name, clip);
    }
    const names = [...clips.keys()].sort();
    for (const name of names) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.addEventListener('click', () => play(name, clips));
      clipList.appendChild(button);
      buttons.set(name, button);
    }
    replayButton.addEventListener('click', () => {
      if (currentName) play(currentName, clips);
    });

    buildPlayback();
    for (const def of PARTS) {
      try {
        await attachPart(model, def);
      } catch (error) {
        partsPanel.append(`${def.name}: ${String(error)}`);
      }
    }
    const quiverScene = partScenes.get('quiver');
    if (quiverScene) setupQuiverArrows(quiverScene);
    try {
      await attachBow(model, names);
    } catch (error) {
      partsPanel.append(`bow: ${String(error)}`);
    }
    model.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      // A skinned mesh's bounding sphere comes from the rest pose, so a close camera can cull
      // the body while it is in view. The player is always on screen, so skip the test.
      if (obj instanceof THREE.SkinnedMesh) obj.frustumCulled = false;
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        if (material instanceof THREE.MeshStandardMaterial) applyOccluderDither(material, occluder);
      }
    });

    status.textContent = `${names.length} clips loaded`;
    if (clips.has('idle')) play('idle', clips);
  } catch (error) {
    status.textContent = `failed to load ${MODEL_URL}\n${String(error)}`;
  }
}

// Camera rig (M4.2). The debug orbit stays available; the rig takes over when a state is picked.
let cameraMode: 'orbit' | 'follow' | 'aim' = 'orbit';
let playerHips: THREE.Object3D | null = null;
const cameraRoot = new THREE.Vector3();
const rig = new OtsRig({ root: cameraRoot, yaw: 0 });
const occluder = createOccluderUniforms(OTS_CAMERA.occluderRadius, OTS_CAMERA.occluderMaxFade);
let occluderAmount = 0;
let rigNeedsSnap = true;

function buildCameraControls(): void {
  const panel = section('camera');
  const picker = document.createElement('select');
  const options: Array<[string, string]> = [
    ['orbit', 'orbit (debug)'],
    ['follow', 'ots_follow'],
    ['aim', 'ots_aim'],
  ];
  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    picker.append(option);
  }
  picker.value = cameraMode;
  picker.addEventListener('change', () => {
    cameraMode = picker.value as typeof cameraMode;
    if (cameraMode === 'orbit') {
      camera.fov = CAMERA.fov;
      camera.updateProjectionMatrix();
    } else {
      rig.setState(cameraMode === 'aim' ? 'ots_aim' : 'ots_follow');
      rigNeedsSnap = true;
    }
  });
  panel.append(picker);
  // Width of the sight-line band. Raise it to see the dither on the body while testing.
  addSlider(
    panel,
    'occluder band (rad)',
    0,
    1,
    0.01,
    OTS_CAMERA.occluderRadius,
    (v) => (occluder.radius.value = v),
  );
  addSlider(
    panel,
    'occluder strength',
    0,
    1,
    0.05,
    OTS_CAMERA.occluderMaxFade,
    (v) => (occluder.maxFade.value = v),
  );
}

renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  mixer?.update(paused ? 0 : dt);
  if (cameraMode === 'orbit') {
    controls.update();
  } else if (playerHips) {
    // The camera follows the player's hips, projected onto the floor.
    playerHips.getWorldPosition(cameraRoot);
    cameraRoot.y = 0;
    const target = { root: cameraRoot, yaw: 0 };
    if (rigNeedsSnap) {
      rig.snap(target);
      rigNeedsSnap = false;
    }
    rig.update(dt, target);
    rig.apply(camera);
  }
  // The dither fades in only while aiming, and only where the body sits on the sight line.
  // On the instant aim is picked, off the instant it is left.
  occluderAmount = cameraMode === 'aim' ? 1 : 0;
  occluder.amount.value = occluderAmount;
  occluder.cam.value.copy(camera.position);
  occluder.look.value.set(rig.lookAt.x, rig.lookAt.y, rig.lookAt.z);
  if (!paused && scrub && current) {
    scrub.value = String((current.time / current.getClip().duration) % 1);
  }
  for (const follow of followers) follow(paused ? 0 : dt);
  renderer.render(scene, camera);
});

void init();
