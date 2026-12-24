/**
 * Standalone debug page for Bodhi's arm animations. Open /bodhi-clips.html in dev.
 *
 * Loads the body and the five rigged long arms (public/models/bodhi_arm_k_rig.glb, from
 * tools/blender/export_arm_clips.py) and runs the M3.3 idle logic on them:
 *
 * - Auto: the seeded RNG schedule (src/actors/arm-idle.ts). Each arm moves between passive, mid and
 *   dynamic on its own timer, with no two neighbours active and at most three active.
 * - Live hand check and yield: hand capsules are measured every frame; when two hands come close the
 *   more active arm scales its sway back toward rest. Red frames (touching) are counted and logged.
 * - Actions: pick an action (the slam now; every one-shot clip the arms export shows up here), then
 *   press an arm's button, or keys 1-5 for the arms left to right. One arm acts at a time; its
 *   neighbours are held passive and the other arms yield around it. The arm feeds out of the nexus by
 *   its exported curve.
 * - Clip viewer: any of an arm's clips on its own, without the schedule or the yield.
 *
 * The timeline at the bottom shows the last 60 s: each arm's level, yield (blue) and hand hits (red).
 * Not part of the game build.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { setBodyTime } from '../fx/body-shading';
import { setEyeTime } from '../fx/eye-material';
import { ARM_COUNT, ARM_ORDER, YIELD_TIMING, type Level } from '../actors/arm-idle';
import { BODY_CHECK_FROM_NEXUS, BodhiArmRig } from '../actors/bodhi-arm-rig';
import { BodhiArms } from '../actors/bodhi-arms';
import { BodhiBody } from '../actors/bodhi-body';
import { addBlock, type BlockDriver } from '../actors/bodhi-block';
import { BodhiLaser, LASER_TIMING, LASER_TUNING } from '../actors/bodhi-laser';
import { LaserFx } from '../fx/laser-fx';
import { BodhiThrow } from '../actors/bodhi-throw';
import { SLUDGE, SludgeField } from '../fx/sludge-fx';
import { bandOf, handGap, type Band, type Capsule } from '../actors/hand-capsules';

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const canvas = requireElement<HTMLCanvasElement>('view');
const status = requireElement<HTMLDivElement>('status');
const controlsEl = requireElement<HTMLDivElement>('controls');
const timeline = requireElement<HTMLCanvasElement>('timeline');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050507);
const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 200);
const orbit = new OrbitControls(camera, canvas);

scene.add(new THREE.HemisphereLight(0xc8d4ff, 0x201418, 0.9));
const key = new THREE.DirectionalLight(0xffd2a8, 2.2);
key.position.set(3, 6, 5);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
scene.add(key, key.target);
const rim = new THREE.DirectionalLight(0xc23a16, 1.6);
rim.position.set(-2, 3, -5);
scene.add(rim);

function resize(): void {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  timeline.width = timeline.clientWidth * Math.min(window.devicePixelRatio, 2);
  timeline.height = timeline.clientHeight * Math.min(window.devicePixelRatio, 2);
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- state

let seed = 7;
const rigs: BodhiArmRig[] = [];
let arms: BodhiArms | null = null;
let body: THREE.Object3D | null = null;
let bodhiBody: BodhiBody | null = null;

// ---------------------------------------------------------------- laser test (arm 2)
// A stand-in player on the floor (WASD / arrows, or "keep running"), the laser aims at it, and hits count.
let laser: BodhiLaser | null = null;
let laserFx: LaserFx | null = null;
let floorLevel = 0;
let metresPerUnit = 1;
const player = new THREE.Vector3();
let playerMesh: THREE.Mesh | null = null;
const keysDown = new Set<string>();
let autoRun = false;
let autoDir = 1;
const laserStats = { shots: 0, hitTime: 0, hitFrames: 0 };
/** The grab and throw (arms 1 and 3) and the sludge they leave. */
const throwers: BodhiThrow[] = [];
/** The arms that can block an arrow at the face, following the green player. */
const blocks: BlockDriver[] = [];
let holdBlock = false;
let sludge: SludgeField | null = null;
const throwStats = { throws: 0, hits: 0, slowedTime: 0 };
/** Game metres: player run speed and the arena (config.ts ARENA, PLAYER_MOVE). */
const PLAYER_RUN = 4.0;
const PLAYER_WALK = 1.1;
const ARENA_HALF = 24.4;
window.addEventListener('keydown', (e) => keysDown.add(e.key.toLowerCase()));
window.addEventListener('keyup', (e) => keysDown.delete(e.key.toLowerCase()));

/** The laser's centre (Bodhi) in world space, and a point some metres in front at a yaw. */
function laserCentre(): THREE.Vector3 {
  const c = laser
    ? (rigs[2]?.manifest['laser'] as { centre: [number, number] } | undefined)?.centre
    : undefined;
  return new THREE.Vector3(c?.[0] ?? 0, floorLevel, c?.[1] ?? 0);
}

function placePlayer(yawDeg: number, metres: number): void {
  const c = laserCentre();
  const a = THREE.MathUtils.degToRad(yawDeg);
  player.set(
    c.x + (Math.sin(a) * metres) / metresPerUnit,
    floorLevel,
    c.z + (Math.cos(a) * metres) / metresPerUnit,
  );
}

const figureView = {
  target: new THREE.Vector3(),
  position: new THREE.Vector3(),
};

/** The camera high behind the player's side of the arena, looking at Bodhi over the floor. */
function viewArena(): void {
  const u = 1 / metresPerUnit;
  const c = laserCentre();
  orbit.target.set(c.x, floorLevel + 4 * u, c.z + 16 * u);
  camera.position.set(c.x + 16 * u, floorLevel + 16 * u, c.z + 46 * u);
  orbit.update();
}

function viewFigure(): void {
  orbit.target.copy(figureView.target);
  camera.position.copy(figureView.position);
  orbit.update();
}

function movePlayer(dt: number): void {
  const u = 1 / metresPerUnit;
  const v = new THREE.Vector3();
  if (autoRun) {
    // Run left and right across the arena at a run, turning at the ends.
    v.x = autoDir;
    const c = laserCentre();
    if ((player.x - c.x) * metresPerUnit > 14) autoDir = -1;
    if ((player.x - c.x) * metresPerUnit < -14) autoDir = 1;
  } else {
    if (keysDown.has('w') || keysDown.has('arrowup')) v.z -= 1;
    if (keysDown.has('s') || keysDown.has('arrowdown')) v.z += 1;
    if (keysDown.has('a') || keysDown.has('arrowleft')) v.x -= 1;
    if (keysDown.has('d') || keysDown.has('arrowright')) v.x += 1;
  }
  if (v.lengthSq() > 0) {
    const speed =
      (keysDown.has('shift') ? PLAYER_WALK : PLAYER_RUN) * (sludge?.slowAt(player) ?? 1);
    v.normalize().multiplyScalar(speed * u * dt);
    player.add(v);
  }
  const c = laserCentre();
  player.x = THREE.MathUtils.clamp(player.x, c.x - ARENA_HALF * u, c.x + ARENA_HALF * u);
  player.z = THREE.MathUtils.clamp(player.z, c.z + 3 * u, c.z + 44 * u);
  if (playerMesh) playerMesh.position.copy(player);
}
let timeScale = 1;
let paused = false;
let showCapsules = true;
let pressed = new Set<number>();
let lastFrame: unknown = null;

const stats = { frames: 0, red: 0, amber: 0, minGap: Infinity, actions: 0 };
const log: string[] = [];
const pairBand = new Map<string, Band>();

// ---------------------------------------------------------------- capsule overlay

interface CapsuleView {
  mesh: THREE.Mesh;
  length: number;
  capsule: Capsule;
  /** For arm bones: shown only while the bone is checked (clear of the nexus). */
  checked: () => boolean;
}
const capsuleGroup = new THREE.Group();
capsuleGroup.name = 'arm_capsules';
scene.add(capsuleGroup);
const bandMaterials: Record<Band, THREE.MeshBasicMaterial> = {
  green: new THREE.MeshBasicMaterial({
    color: 0x2fbf55,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
  }),
  amber: new THREE.MeshBasicMaterial({
    color: 0xffa000,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
  }),
  red: new THREE.MeshBasicMaterial({
    color: 0xff2020,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
  }),
};
const bodyMaterial = new THREE.MeshBasicMaterial({
  color: 0x2f8fbf,
  transparent: true,
  opacity: 0.12,
  depthWrite: false,
});
const capsuleViews: CapsuleView[][] = [];
/** Which capsules are amber or red this frame. */
const capsuleBands = new Map<Capsule, Band>();

function buildCapsuleViews(rig: BodhiArmRig): void {
  const make = (h: { capsule: Capsule; length: number }, checked: () => boolean): CapsuleView => {
    const mesh = new THREE.Mesh(
      new THREE.CapsuleGeometry(h.capsule.radius, h.length, 4, 10),
      bandMaterials.green,
    );
    mesh.renderOrder = 10;
    capsuleGroup.add(mesh);
    return { mesh, length: h.length, capsule: h.capsule, checked };
  };
  capsuleViews[rig.arm] = [
    ...rig.hand.map((h) => make(h, () => true)),
    ...rig.body.map((b) => make(b, () => rig.bodyChecked(b))),
  ];
}

const UP = new THREE.Vector3(0, 1, 0);
const dir = new THREE.Vector3();
function placeCapsules(rig: BodhiArmRig): void {
  const views = capsuleViews[rig.arm];
  if (!views) return;
  for (const view of views) {
    view.mesh.visible = view.checked();
    if (!view.mesh.visible) continue;
    const a = view.capsule.a as THREE.Vector3;
    const b = view.capsule.b as THREE.Vector3;
    view.mesh.position.copy(a).add(b).multiplyScalar(0.5);
    dir.subVectors(b, a);
    if (dir.lengthSq() > 1e-12) view.mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
    const band = capsuleBands.get(view.capsule);
    const isHand = rig.hand.some((h) => h.capsule === view.capsule);
    view.mesh.material = band ? bandMaterials[band] : isHand ? bandMaterials.green : bodyMaterial;
  }
}

// ---------------------------------------------------------------- panel

const LEVEL_COLOURS: Record<Level, string> = {
  passive: '#3a4650',
  mid: '#e0a020',
  dynamic: '#e03030',
};
/** Per arm: its state readout, one button per action it has (slam, swipe...), and its idle level override. */
const rowViews = new Map<
  number,
  {
    state: HTMLSpanElement;
    acts: Map<string, HTMLButtonElement>;
    force: HTMLSelectElement;
  }
>();
/** The action the arm buttons and keys 1-5 play. */
let selectedAction = 'slam';
const modeButtons = new Map<string, HTMLButtonElement>();
let mode = 'auto';

function heading(text: string): void {
  const h = document.createElement('h2');
  h.textContent = text;
  controlsEl.append(h);
}

function button(parent: HTMLElement, text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onClick);
  parent.append(b);
  return b;
}

function setMode(next: string): void {
  if (!arms) return;
  mode = next;
  for (const [name, b] of modeButtons) b.setAttribute('aria-pressed', String(name === next));
  for (const rig of rigs) rig.solo(null);
  const level: Level | null = next === 'auto' ? null : (next as Level);
  for (let k = 0; k < ARM_COUNT; k++) {
    arms.force(k, level);
    const row = rowViews.get(k);
    if (row) row.force.value = level ?? 'auto';
  }
  soloPicker.value = '';
}

/** Plays the selected action (or `action`) on an arm. */
function act(arm: number, action = selectedAction): boolean {
  if (!arms) return false;
  if (!arms.play(arm, action)) {
    const busy = arms.actingArm;
    pushLog(busy !== null ? `busy: arm ${busy} is acting` : `arm ${arm} cannot play ${action} now`);
    return false;
  }
  stats.actions++;
  pushLog(`${action} arm ${arm}`);
  return true;
}

function slam(arm: number): boolean {
  return act(arm, 'slam');
}

// Keys 1-5 play the selected action on the arms left to right (4, 1, 2, 3, 0).
window.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
  const n = Number(event.key);
  const arm = Number.isInteger(n) && n >= 1 && n <= 5 ? ARM_ORDER[n - 1] : undefined;
  if (arm !== undefined) act(arm);
});

let soloPicker: HTMLSelectElement;
let soloArm: HTMLSelectElement;

function buildPanel(): void {
  heading('Idle mode');
  const modes = document.createElement('div');
  controlsEl.append(modes);
  for (const [name, label] of [
    ['auto', 'auto (RNG)'],
    ['passive', 'all passive'],
    ['mid', 'all mid'],
    ['dynamic', 'all dynamic'],
  ] as const) {
    modeButtons.set(
      name,
      button(modes, label, () => setMode(name)),
    );
  }
  modeButtons.get('auto')?.setAttribute('aria-pressed', 'true');

  const seedRow = document.createElement('div');
  seedRow.append('seed ');
  const seedInput = document.createElement('input');
  seedInput.type = 'number';
  seedInput.value = String(seed);
  seedInput.style.width = '70px';
  seedRow.append(seedInput);
  button(seedRow, 'reseed', () => {
    seed = Number(seedInput.value) || 0;
    arms?.reseed(seed);
    pushLog(`reseed ${seed}`);
  });
  button(seedRow, 'random', () => {
    seed = Math.floor(Math.random() * 1e6);
    seedInput.value = String(seed);
    arms?.reseed(seed);
    pushLog(`reseed ${seed}`);
  });
  controlsEl.append(seedRow);

  const speedRow = document.createElement('label');
  speedRow.style.display = 'block';
  const speedText = document.createElement('span');
  speedText.textContent = 'speed 1x ';
  const speed = document.createElement('input');
  speed.type = 'range';
  speed.min = '0.25';
  speed.max = '8';
  speed.step = '0.25';
  speed.value = '1';
  speed.addEventListener('input', () => {
    timeScale = Number(speed.value);
    speedText.textContent = `speed ${timeScale}x `;
  });
  speedRow.append(speedText, speed);
  controlsEl.append(speedRow);

  const toggles = document.createElement('div');
  const toggle = (label: string, initial: boolean, set: (v: boolean) => void): void => {
    const l = document.createElement('label');
    l.style.marginRight = '8px';
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = initial;
    c.addEventListener('change', () => set(c.checked));
    l.append(c, ` ${label}`);
    toggles.append(l);
  };
  toggle('pause', false, (v) => (paused = v));
  toggle('capsules', true, (v) => {
    showCapsules = v;
    capsuleGroup.visible = v;
  });
  toggle('yield', true, (v) => {
    if (arms) arms.yieldEnabled = v;
  });
  toggle('body', true, (v) => {
    if (body) body.visible = v;
  });
  controlsEl.append(toggles);

  heading('Actions');
  const actionRow = document.createElement('div');
  const actionPicker = document.createElement('select');
  for (const name of arms?.actionNames ?? []) {
    const o = document.createElement('option');
    o.value = name;
    o.textContent = name;
    actionPicker.append(o);
  }
  if (!actionPicker.querySelector(`option[value="${selectedAction}"]`))
    selectedAction = actionPicker.value;
  actionPicker.value = selectedAction;
  actionPicker.addEventListener('change', () => {
    selectedAction = actionPicker.value;
  });
  actionRow.append(actionPicker, ' ');
  button(actionRow, 'random arm', () => {
    const arm = ARM_ORDER[Math.floor(Math.random() * ARM_ORDER.length)];
    if (arm !== undefined) act(arm);
  });
  const hint = document.createElement('div');
  hint.style.color = '#7d8f99';
  hint.textContent =
    'press an action button on an arm below; keys 1-5 (arms left to right) and random arm play the picked action';
  controlsEl.append(actionRow, hint);

  heading('Body');
  const bodyRow = document.createElement('div');
  button(bodyRow, 'head hurt', () => {
    if (bodhiBody?.playHurt()) pushLog('head hurt');
  });
  controlsEl.append(bodyRow);

  heading('Arms (left to right)');
  for (const arm of ARM_ORDER) {
    const row = document.createElement('div');
    row.className = 'arm-row';
    const name = document.createElement('span');
    name.textContent = `arm ${arm}`;
    const state = document.createElement('span');
    state.className = 'state';
    const force = document.createElement('select');
    for (const v of ['auto', 'passive', 'mid', 'dynamic']) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = v;
      force.append(o);
    }
    force.addEventListener('change', () =>
      arms?.force(arm, force.value === 'auto' ? null : (force.value as Level)),
    );
    row.append(name, state, force);
    const acts = new Map<string, HTMLButtonElement>();
    // Slam first, so each arm's own attack (swipe, laser) lines up in the next column.
    const names = [...(rigs[arm]?.actionNames ?? [])].sort((a, b) =>
      a === 'slam' ? -1 : b === 'slam' ? 1 : a.localeCompare(b),
    );
    for (const action of names) {
      const b = button(row, action, () => act(arm, action));
      b.title = `play ${action} on arm ${arm}`;
      acts.set(action, b);
    }
    controlsEl.append(row);
    rowViews.set(arm, { state, acts, force });
  }

  heading('Clip viewer (one arm, no schedule)');
  const soloRow = document.createElement('div');
  soloArm = document.createElement('select');
  for (const arm of ARM_ORDER) {
    const o = document.createElement('option');
    o.value = String(arm);
    o.textContent = `arm ${arm}`;
    soloArm.append(o);
  }
  soloPicker = document.createElement('select');
  const fillClips = (): void => {
    const keep = soloPicker.value;
    soloPicker.replaceChildren();
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '(blended idle)';
    soloPicker.append(none);
    for (const name of rigs[Number(soloArm.value)]?.clipNames ?? []) {
      const o = document.createElement('option');
      o.value = name;
      o.textContent = name;
      soloPicker.append(o);
    }
    soloPicker.value = keep;
    if (soloPicker.value !== keep) soloPicker.value = '';
  };
  fillClips();
  const applySolo = (): void => {
    const arm = Number(soloArm.value);
    for (const rig of rigs) if (rig.arm !== arm && rig.soloName) rig.solo(null);
    rigs[arm]?.solo(soloPicker.value || null);
  };
  soloPicker.addEventListener('change', applySolo);
  soloArm.addEventListener('change', () => {
    fillClips();
    applySolo();
  });
  soloRow.append(soloArm, ' ', soloPicker);
  button(soloRow, 'replay', applySolo);
  controlsEl.append(soloRow);

  if (laser) {
    heading('Laser (arm 2)');
    const lr = document.createElement('div');
    button(lr, 'fire laser', () => {
      if (act(2, 'laser')) laserStats.shots++;
    });
    lr.append(' ');
    button(lr, 'view arena', () => viewArena());
    lr.append(' ');
    button(lr, 'view figure', () => viewFigure());
    controlsEl.append(lr);
    const lr2 = document.createElement('label');
    const run = document.createElement('input');
    run.type = 'checkbox';
    run.addEventListener('change', () => (autoRun = run.checked));
    lr2.append(run, ' keep running (left-right at 4 m/s)');
    controlsEl.append(lr2);
    if (throwers.length > 0) {
      const tr = document.createElement('div');
      button(tr, 'throw (nearer arm)', () => {
        // The arm on the player's side throws (arm 1 on Bodhi's right, arm 3 on his left).
        const c = laserCentre();
        const arm = player.x - c.x < 0 ? 1 : 3;
        if (act(arm, 'throw')) throwStats.throws++;
      });
      controlsEl.append(tr);
    }
    const lr3 = document.createElement('div');
    button(lr3, 'player near', () => placePlayer(0, 10));
    lr3.append(' ');
    button(lr3, 'player mid', () => placePlayer(0, 20));
    lr3.append(' ');
    button(lr3, 'player far', () => placePlayer(25, 38));
    const lr4 = document.createElement('label');
    const keep = document.createElement('input');
    keep.type = 'checkbox';
    keep.addEventListener('change', () => (holdBlock = keep.checked));
    lr4.append(keep, ' keep a blocking hand up (it follows the player)');
    controlsEl.append(lr4);
    controlsEl.append(lr3);
    const lh = document.createElement('div');
    lh.style.color = '#7d8f99';
    lh.textContent = `move the green player: WASD / arrows (shift walks). Charge ${LASER_TIMING.charge} s, recoil ${LASER_TIMING.recoil} s, beam ${LASER_TIMING.fire} s chasing at ${LASER_TUNING.fireSpeed} m/s (a run is ${PLAYER_RUN}).`;
    controlsEl.append(lh);
    const ls = document.createElement('div');
    ls.id = 'laser-stats';
    ls.style.whiteSpace = 'pre';
    controlsEl.append(ls);
  }

  heading('Arm check (hands and arms)');
  const statsEl = document.createElement('div');
  statsEl.id = 'stats';
  controlsEl.append(statsEl);
  button(controlsEl, 'reset counts', () => {
    stats.frames = 0;
    stats.red = 0;
    stats.amber = 0;
    stats.minGap = Infinity;
    log.length = 0;
  });
  const logEl = document.createElement('div');
  logEl.id = 'log';
  controlsEl.append(logEl);
}

function pushLog(line: string): void {
  log.unshift(`${(arms?.scheduler.time ?? 0).toFixed(1).padStart(6)}s  ${line}`);
  if (log.length > 40) log.length = 40;
}

function refreshPanel(fps: number): void {
  if (!arms) return;
  const scheduler = arms.scheduler;
  for (const arm of ARM_ORDER) {
    const row = rowViews.get(arm);
    const rig = rigs[arm];
    if (!row || !rig) continue;
    const v = scheduler.view(arm);
    const s = arms.scale[arm] ?? 1;
    const st = arms.stageOf(arm);
    const what = rig.soloName
      ? `solo ${rig.soloName.replace('idle_', '')}`
      : st
        ? `${st.action.toUpperCase()} ${st.phase}`
        : v.level;
    const w = v.level === 'mid' ? v.mid : v.level === 'dynamic' ? v.dynamic : 0;
    row.state.textContent = `${what.padEnd(8)} w${w.toFixed(2)} y${s.toFixed(2)}`;
    row.state.style.color = st ? '#ffffff' : pressed.has(arm) ? '#6fb6ff' : LEVEL_COLOURS[v.level];
    for (const [action, b] of row.acts)
      b.disabled =
        st !== undefined ||
        rig.soloName !== null ||
        (action === 'block' ? arms.guarding : arms.stage) !== null;
  }
  const active = ARM_ORDER.filter((a) => scheduler.isActive(a)).join(',');
  const lsEl = document.getElementById('laser-stats');
  if (lsEl && laser) {
    const c = laserCentre();
    const dist = Math.hypot(player.x - c.x, player.z - c.z) * metresPerUnit;
    lsEl.textContent =
      `phase ${laser.phase.padEnd(7)} ${laser.hitting ? 'HIT' : '   '}  player ${dist.toFixed(1)} m out\n` +
      `shots ${laserStats.shots}  time in the beam ${laserStats.hitTime.toFixed(2)} s\n` +
      `throws ${throwStats.throws}  hits ${throwStats.hits}  time slowed in sludge ${throwStats.slowedTime.toFixed(1)} s (x${SLUDGE.slow})`;
  }
  const statsEl = document.getElementById('stats');
  if (statsEl) {
    statsEl.textContent =
      `frames ${stats.frames}  red ${stats.red}  amber ${stats.amber}\n` +
      `closest gap seen ${Number.isFinite(stats.minGap) ? stats.minGap.toFixed(3) : '-'} (margin ${YIELD_TIMING.margin})\n` +
      `active now [${active}]  actions ${stats.actions}  live-check saves ${arms.emergencies}`;
  }
  const logEl = document.getElementById('log');
  if (logEl) logEl.textContent = log.join('\n');
  status.textContent = `t ${scheduler.time.toFixed(1)} s  ${fps.toFixed(0)} fps  seed ${seed}  mode ${mode}`;
}

// ---------------------------------------------------------------- timeline

interface Sample {
  level: Level[];
  weight: number[];
  yieldScale: number[];
  slam: boolean[];
  red: boolean;
  t: number;
}
const history: Sample[] = [];
const HISTORY_SECONDS = 60;
const SAMPLE_EVERY = 0.1;
let sampleClock = 0;
let redSinceSample = false;

function sample(): void {
  if (!arms) return;
  const scheduler = arms.scheduler;
  const s: Sample = {
    level: [],
    weight: [],
    yieldScale: [],
    slam: [],
    red: redSinceSample,
    t: scheduler.time,
  };
  for (let k = 0; k < ARM_COUNT; k++) {
    const v = scheduler.view(k);
    s.level[k] = v.level;
    s.weight[k] = v.level === 'mid' ? v.mid : v.level === 'dynamic' ? v.dynamic : 0;
    s.yieldScale[k] = arms.scale[k] ?? 1;
    s.slam[k] = rigs[k]?.acting ?? false;
  }
  history.push(s);
  while (history.length > HISTORY_SECONDS / SAMPLE_EVERY) history.shift();
  redSinceSample = false;
}

function drawTimeline(): void {
  const ctx = timeline.getContext('2d');
  if (!ctx) return;
  const W = timeline.width;
  const H = timeline.height;
  const dpr = W / Math.max(1, timeline.clientWidth);
  ctx.clearRect(0, 0, W, H);
  const left = 54 * dpr;
  const top = 8 * dpr;
  const rowH = (H - top - 32 * dpr) / ARM_COUNT;
  const n = HISTORY_SECONDS / SAMPLE_EVERY;
  const colW = (W - left - 8 * dpr) / n;
  ctx.font = `${11 * dpr}px monospace`;
  ARM_ORDER.forEach((arm, r) => {
    const y = top + r * rowH;
    ctx.fillStyle = '#9fb4c0';
    ctx.fillText(`arm ${arm}`, 6 * dpr, y + rowH * 0.65);
    history.forEach((s, i) => {
      const x = left + (n - history.length + i) * colW;
      const level = s.level[arm] ?? 'passive';
      const w = s.weight[arm] ?? 0;
      ctx.fillStyle = LEVEL_COLOURS.passive;
      ctx.fillRect(x, y + 2, colW + 0.5, rowH - 4);
      if (level !== 'passive' && w > 0) {
        ctx.globalAlpha = 0.25 + 0.75 * w;
        ctx.fillStyle = LEVEL_COLOURS[level];
        const h = (rowH - 4) * w;
        ctx.fillRect(x, y + 2 + (rowH - 4 - h), colW + 0.5, h);
        ctx.globalAlpha = 1;
      }
      if (s.slam[arm]) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x, y + 2, colW + 0.5, rowH - 4);
      }
      const ys = s.yieldScale[arm] ?? 1;
      if (ys < 0.999) {
        ctx.fillStyle = '#4fa3ff';
        ctx.fillRect(x, y + 2, colW + 0.5, (rowH - 4) * (1 - ys) * 0.5);
      }
    });
  });
  history.forEach((s, i) => {
    if (!s.red) return;
    const x = left + (n - history.length + i) * colW;
    ctx.fillStyle = '#ff2020';
    ctx.fillRect(x, H - 28 * dpr, Math.max(2, colW), 8 * dpr);
  });
  ctx.fillStyle = '#6f8290';
  ctx.fillText('hits', 6 * dpr, H - 20 * dpr);
  ctx.fillText(
    'last 60 s   grey passive · amber mid · red dynamic · white action · blue yield · red ticks = arms touching',
    left,
    H - 5 * dpr,
  );
}

// ---------------------------------------------------------------- loop

const clock = new THREE.Clock();
let fpsSmoothed = 60;
let panelClock = 0;

function step(rawDt: number): void {
  if (!arms || paused) return; // paused: no update at all, so a seed replays exactly
  const dt = Math.min(rawDt, 0.1) * timeScale;
  scene.updateMatrixWorld(true);
  if (laser) {
    movePlayer(dt);
    laser.update(dt, player);
  }
  for (const th of throwers) th.update(dt, player);
  for (const block of blocks) {
    block.hold = holdBlock;
    block.aimAt(player, dt);
  }
  const frame = arms.update(dt);
  bodhiBody?.update(dt);
  for (const th of throwers) {
    th.afterPose(dt, player);
    if (th.landed?.onPlayer) throwStats.hits++;
  }
  if (sludge) {
    sludge.update(dt, throwers);
    if (dt > 0 && sludge.slowAt(player) < 1) throwStats.slowedTime += dt;
  }
  if (laser && laserFx) {
    laser.afterPose(player);
    laserFx.update(dt, laser);
    if (laser.hitting && dt > 0) {
      laserStats.hitTime += dt;
      laserStats.hitFrames++;
    }
    if (playerMesh)
      (playerMesh.material as THREE.MeshStandardMaterial).emissive.setHex(
        laser.hitting ? 0xff2a10 : 0x0a5a40,
      );
  }
  lastFrame = frame;
  pressed = frame.pressed;
  for (const f of frame.actionsFinished) pushLog(`${f.action} arm ${f.arm} done`);
  for (const arm of frame.calmed) pushLog(`calmed arm ${arm} (still touching at rest)`);

  capsuleBands.clear();
  let anyRed = false;
  let anyAmber = false;
  for (const p of frame.gaps) {
    const band = bandOf(p.gap, YIELD_TIMING.margin);
    if (band !== 'green' && showCapsules) {
      const la = rigs[p.a]?.updateCapsules().slice() ?? [];
      const lb = rigs[p.b]?.updateCapsules().slice() ?? [];
      const g = handGap(la, lb);
      for (const c of [la[g.i], lb[g.j]]) {
        if (c && capsuleBands.get(c) !== 'red') capsuleBands.set(c, band);
      }
    }
    if (band === 'red') anyRed = true;
    if (band === 'amber') anyAmber = true;
    if (dt > 0) stats.minGap = Math.min(stats.minGap, p.gap);
    const keyName = `${p.a}-${p.b}`;
    const before = pairBand.get(keyName) ?? 'green';
    if (band !== before && band !== 'green' && dt > 0) {
      pushLog(`${band.padEnd(5)} arms ${p.a}/${p.b} gap ${p.gap.toFixed(3)}`);
    }
    pairBand.set(keyName, band);
  }
  if (dt > 0) {
    stats.frames++;
    if (anyRed) {
      stats.red++;
      redSinceSample = true;
    } else if (anyAmber) stats.amber++;
  }
  if (showCapsules) rigs.forEach((rig) => placeCapsules(rig));

  sampleClock += dt;
  while (sampleClock >= SAMPLE_EVERY) {
    sampleClock -= SAMPLE_EVERY;
    sample();
  }
}

renderer.setAnimationLoop(() => {
  const rawDt = clock.getDelta();
  if (rigs.length === ARM_COUNT) step(rawDt);
  const t = clock.elapsedTime;
  for (const rig of rigs) setEyeTime(rig.root, t);
  if (body) {
    setEyeTime(body, t);
    setBodyTime(body, t);
  }
  orbit.update();
  renderer.render(scene, camera);
  fpsSmoothed += (1 / Math.max(rawDt, 1e-3) - fpsSmoothed) * 0.05;
  panelClock += rawDt;
  if (panelClock > 0.1 && rigs.length === ARM_COUNT) {
    panelClock = 0;
    refreshPanel(fpsSmoothed);
    drawTimeline();
  }
});

// ---------------------------------------------------------------- load

async function init(): Promise<void> {
  try {
    // The rigged body (head bone, hurt reaction); it shades, fits the hood void and adds its eye.
    bodhiBody = await BodhiBody.load();
    body = bodhiBody.root;
    scene.add(body);

    const loaded = await Promise.all(
      Array.from({ length: ARM_COUNT }, (_, k) => BodhiArmRig.load(k)),
    );
    for (const rig of loaded) {
      rigs[rig.arm] = rig;
      scene.add(rig.root);
      buildCapsuleViews(rig);
    }
    arms = new BodhiArms(rigs, seed);

    // Frame the figure at rest, with a floor under the body.
    scene.updateMatrixWorld(true);
    // Body and hands only: the hidden arm length runs through the body and under the floor.
    const box = new THREE.Box3().setFromObject(body);
    const floorY = box.min.y;
    const p = new THREE.Vector3();
    for (const rig of rigs) {
      for (const h of rig.hand) box.expandByPoint(h.bone.getWorldPosition(p));
    }
    // ...and the slam landing zone: the ground up to two body depths in front (+Z is the front).
    const bodyBox = new THREE.Box3().setFromObject(body);
    const depth = bodyBox.max.z - bodyBox.min.z;
    box.expandByPoint(new THREE.Vector3(bodyBox.min.x, floorY, bodyBox.max.z + 2 * depth));
    box.expandByPoint(new THREE.Vector3(bodyBox.max.x, floorY, bodyBox.max.z + 2 * depth));
    box.expandByScalar(0.15);
    const centre = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(size * 1.5, 64),
      new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.95 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = floorY;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new THREE.GridHelper(size * 2, 20, 0x335566, 0x1a2a33);
    grid.position.y = floorY + 0.001;
    scene.add(grid);
    // Aim a little low, so the figure sits above the timeline strip.
    orbit.target.copy(centre).add(new THREE.Vector3(0, -0.12 * size, 0));
    camera.position.copy(orbit.target).add(new THREE.Vector3(0.35 * size, 0.38 * size, 1.2 * size));
    key.target.position.copy(centre);
    const ext = size * 0.9;
    Object.assign(key.shadow.camera, {
      left: -ext,
      right: ext,
      top: ext,
      bottom: -ext,
      near: 0.1,
      far: size * 6,
    });
    key.position.copy(centre).add(new THREE.Vector3(0.6 * size, 1.4 * size, 1.0 * size));
    key.shadow.camera.updateProjectionMatrix();
    orbit.update();
    figureView.target.copy(orbit.target);
    figureView.position.copy(camera.position);

    // The laser (arm 2) and a stand-in player, at game scale (the figure is metresPerUnit metres a unit).
    floorLevel = floorY;
    const rig2 = rigs[2];
    const lm = rig2?.manifest['laser'] as { game_scale: number } | undefined;
    if (rig2 && lm) {
      metresPerUnit = lm.game_scale;
      laser = BodhiLaser.fromRig(rig2, floorY, metresPerUnit);
      laserFx = new LaserFx(1 / metresPerUnit);
      scene.add(laserFx.group);
      const u = 1 / metresPerUnit;
      playerMesh = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.35 * u, 1.2 * u, 4, 12).translate(0, 0.95 * u, 0),
        new THREE.MeshStandardMaterial({
          color: 0x1c3a30,
          emissive: 0x0a5a40,
          roughness: 0.6,
        }),
      );
      playerMesh.castShadow = true;
      scene.add(playerMesh);
      placePlayer(0, 20);
      playerMesh.position.copy(player);
      for (const rig of rigs) {
        const block = addBlock(rig);
        if (block) blocks.push(block);
      }
      // The grab and throw: arms 1 and 3 throw balls of themselves that splat into sludge.
      const centre = (rig2.manifest['laser'] as { centre: [number, number] }).centre;
      sludge = new SludgeField(floorY, u);
      scene.add(sludge.group);
      for (const k of [1, 3]) {
        const rig = rigs[k];
        if (!rig) continue;
        const th = BodhiThrow.fromRig(rig, centre, floorY, metresPerUnit);
        if (!th) continue;
        let mat: THREE.Material | null = null;
        rig.root.traverse((o) => {
          const m = (o as THREE.Mesh).material;
          // the arm's own (spectral) material, not an eye's
          if (!mat && (o as THREE.Mesh).isMesh && m && !o.name.startsWith('eye_'))
            mat = Array.isArray(m) ? (m[0] ?? null) : m;
        });
        if (mat) sludge.addThrower(th, mat);
        throwers.push(th);
      }
      // The arena floor (50 m square) and its edge.
      const half = ARENA_HALF * u;
      const cc = laserCentre();
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(2 * half, 47 * u).rotateX(-Math.PI / 2)),
        new THREE.LineBasicMaterial({ color: 0x335566 }),
      );
      edge.position.set(cc.x, floorY + 0.002, cc.z + 20 * u);
      scene.add(edge);
      const bigFloor = new THREE.Mesh(
        new THREE.PlaneGeometry(2 * half + 2, 60 * u).rotateX(-Math.PI / 2),
        new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.95 }),
      );
      bigFloor.position.set(cc.x, floorY - 0.002, cc.z + 20 * u);
      bigFloor.receiveShadow = true;
      scene.add(bigFloor);
    }
    buildPanel();
  } catch (error) {
    status.textContent = `failed to load\n${String(error)}`;
    console.error(error);
  }
}

/**
 * Test hook: steps the simulation without rendering, so long runs can be checked quickly. Used by the
 * headless check; harmless in the browser.
 */
Object.assign(window, {
  __bodhi: {
    simulate(seconds: number, dt = 1 / 60): typeof stats {
      const wasPaused = paused;
      paused = false;
      for (let t = 0; t < seconds; t += dt) step(dt / timeScale);
      paused = wasPaused;
      return { ...stats };
    },
    slam,
    play: act,
    setMode,
    stats,
    log,
    reseed(next: number): void {
      seed = next;
      arms?.reseed(next);
    },
    resetStats(): void {
      Object.assign(stats, {
        frames: 0,
        red: 0,
        amber: 0,
        minGap: Infinity,
        actions: 0,
      });
      log.length = 0;
    },
    arms: (): BodhiArms | null => arms,
    yieldTiming: YIELD_TIMING,
    camera,
    orbit,
    bodyFromNexus: BODY_CHECK_FROM_NEXUS,
    lastFrame: (): unknown => lastFrame,
    ready: (): boolean => arms !== null,
    laser: (): BodhiLaser | null => laser,
    laserStats,
    throwStats,
    throwers: (): BodhiThrow[] => throwers,
    player,
    placePlayer,
    setAutoRun(on: boolean): void {
      autoRun = on;
    },
    slamming: (): boolean => arms?.stage != null,
  },
});

void init();
