/**
 * Debug page for the pawn march (M6.2). Open /pawn-clips.html in dev. Not part of the game build.
 *
 * Spawn pawns (three designs; each one gets its own seeded marble variant) and they rise from the
 * floor, then march toward the green player capsule. Walk with WASD or arrows, Shift to run. Click a
 * pawn to hit it: a hit staggers it, and its last HP kills it (crack, fall, fade). Numbers live in
 * PAWN_MARCH (src/game/config.ts).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadGltf } from '../core/assets';
import { ARENA, PAWN_EYE, PAWN_EYE_SIZE, PAWN_MARCH } from '../game/config';
import { PawnMarch, resolvePawnCollisions } from '../actors/pawn-march';
import { createEyeMaterial, eyeUniformsOf, setEyeTime } from '../fx/eye-material';

// Player walk and run speeds (m/s), matching PLAYER_MOVE.clipSpeed (aim walk forward, run forward).
const WALK = 1.07;
const RUN = 4.0;
const AUTO_EVERY = 2.5;

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const canvas = requireElement<HTMLCanvasElement>('view');
const statusEl = requireElement<HTMLDivElement>('status');
const designSel = requireElement<HTMLSelectElement>('design');
const countSel = requireElement<HTMLSelectElement>('count');
const hpSel = requireElement<HTMLSelectElement>('hp');
const autoBox = requireElement<HTMLInputElement>('auto');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x050507);
const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 200);
const orbit = new OrbitControls(camera, canvas);
orbit.target.set(0, 1.2, 0);
camera.position.set(0, 9, 26);
orbit.update();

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
}
window.addEventListener('resize', resize);
resize();

// Floor: the arena at game scale (ARENA.halfWidth on each side).
const half = ARENA.halfWidth;
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(2 * half, 2 * half),
  new THREE.MeshStandardMaterial({ color: 0x1a1a1f, roughness: 0.95 }),
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(2 * half, 50, 0x3a3a48, 0x23232c);
grid.position.y = 0.002;
scene.add(grid);

// The green player capsule (same look as the stand-in in bodhi-clips), 1.9 m tall.
const player = new THREE.Vector3(ARENA.playerStart.x, 0, ARENA.playerStart.z);
const playerMesh = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.35, 1.2, 4, 12).translate(0, 0.95, 0),
  new THREE.MeshStandardMaterial({ color: 0x1c3a30, emissive: 0x0a5a40, roughness: 0.6 }),
);
playerMesh.castShadow = true;
scene.add(playerMesh);

const keys = new Set<string>();
window.addEventListener('keydown', (e) => keys.add(e.key.toLowerCase()));
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

function movePlayer(dt: number): void {
  let x = 0;
  let z = 0;
  if (keys.has('a') || keys.has('arrowleft')) x -= 1;
  if (keys.has('d') || keys.has('arrowright')) x += 1;
  if (keys.has('w') || keys.has('arrowup')) z -= 1;
  if (keys.has('s') || keys.has('arrowdown')) z += 1;
  if (x !== 0 || z !== 0) {
    const len = Math.hypot(x, z);
    const speed = keys.has('shift') ? RUN : WALK;
    player.x += (x / len) * speed * dt;
    player.z += (z / len) * speed * dt;
  }
  const lim = ARENA.halfWidth - ARENA.margin;
  player.x = Math.min(lim, Math.max(-lim, player.x));
  player.z = Math.min(lim, Math.max(-lim, player.z));
  playerMesh.position.copy(player);
}

// ---------------------------------------------------------------- pawns

interface PawnView {
  march: PawnMarch;
  pivot: THREE.Group;
  body: THREE.Object3D;
  eye: THREE.Mesh;
  glow: THREE.Mesh;
  mats: THREE.MeshStandardMaterial[];
  reportedReach: boolean;
}

const models = new Map<number, Promise<THREE.Object3D>>();
const views: PawnView[] = [];
let spawnSeq = 0;
let autoClock = 0;
const counters = { hits: 0, deaths: 0, reached: 0 };

/** Deterministic 0..1 value from an integer key, so each spawn's variant is repeatable. */
function rnd(k: number): number {
  const s = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function modelFor(design: number): Promise<THREE.Object3D> {
  let m = models.get(design);
  if (!m) {
    m = loadGltf(`/models/pawn_${design}.glb`).then((g) => g.scene);
    models.set(design, m);
  }
  return m;
}

/** Each spawn gets its own texture offset, rotation and a slight tint, on a copy of the material. */
function varyMaterial(m: THREE.MeshStandardMaterial, k: number): void {
  if (m.map) {
    m.map = m.map.clone();
    m.map.center.set(0.5, 0.5);
    m.map.offset.set(rnd(k + 1), rnd(k + 2));
    m.map.rotation = rnd(k + 3) * Math.PI * 2;
    m.map.needsUpdate = true;
  }
  const b = 0.94 + rnd(k + 4) * 0.12;
  m.color.setRGB(b * (1 + (rnd(k + 5) - 0.5) * 0.08), b, b * (1 + (rnd(k + 6) - 0.5) * 0.08));
}

async function spawnOne(design: number, hp: number): Promise<void> {
  if (views.filter((v) => !v.march.removed).length >= PAWN_MARCH.maxActive) {
    statusEl.dataset.note = 'cap reached (12 active)';
    return;
  }
  const model = await modelFor(design);
  const seq = spawnSeq++;
  const a = rnd(seq * 3 + 1) * Math.PI * 2;
  const r = 9 + rnd(seq * 3 + 2) * 6;
  const x = Math.min(half - 1, Math.max(-half + 1, player.x + Math.sin(a) * r));
  const z = Math.min(half - 1, Math.max(-half + 1, player.z + Math.cos(a) * r));

  const body = model.clone(true);
  const pivot = new THREE.Group();
  pivot.rotation.order = 'YXZ';
  pivot.add(body);
  scene.add(pivot);

  const mats: THREE.MeshStandardMaterial[] = [];
  const view = {} as PawnView;
  body.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.castShadow = true;
    const mat = (o.material as THREE.MeshStandardMaterial).clone();
    varyMaterial(mat, seq * 17);
    o.material = mat;
    mats.push(mat);
    o.userData.pawn = view;
  });

  const glow = new THREE.Mesh(
    new THREE.RingGeometry(0.3, 1.1, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x7fd6ff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  glow.position.set(x, 0.01, z);
  scene.add(glow);

  // The eye: an orb, a full sphere with Bodhi's eye shader (flame, slit pupil, glow) drawn over
  // its front half and shaded as a ball. Its front faces the pawn's front (+z). Not named eye_*, so
  // applyEyeMaterial (which flattens and re-orients Bodhi's disc eyes) leaves it alone.
  const anchor = PAWN_EYE[Math.min(Math.max(design, 1), PAWN_EYE.length) - 1] ?? PAWN_EYE[0];
  const eyeGeometry = new THREE.SphereGeometry(1, 32, 20);
  const unit = eyeGeometry.getAttribute('position');
  const eyeUv = new Float32Array(unit.count * 2);
  for (let i = 0; i < unit.count; i += 1) {
    eyeUv[i * 2] = unit.getX(i);
    eyeUv[i * 2 + 1] = unit.getY(i);
  }
  eyeGeometry.setAttribute('eyeUv', new THREE.BufferAttribute(eyeUv, 2));
  const eyeMaterial = createEyeMaterial();
  const orbUniforms = eyeUniformsOf(eyeMaterial);
  if (orbUniforms !== undefined) orbUniforms.uOrb.value = 1;
  const eye = new THREE.Mesh(eyeGeometry, eyeMaterial);
  eye.name = 'orb_pawn';
  eye.scale.setScalar(PAWN_EYE_SIZE.radius);
  eye.position.set(anchor.x, anchor.y, anchor.z);
  body.add(eye);

  Object.assign(view, {
    march: new PawnMarch(x, z, hp, player),
    pivot,
    body,
    eye,
    glow,
    mats,
    reportedReach: false,
  });
  views.push(view);
}

function disposeView(v: PawnView): void {
  scene.remove(v.pivot);
  scene.remove(v.glow);
  v.glow.geometry.dispose();
  (v.glow.material as THREE.Material).dispose();
  for (const m of v.mats) {
    m.map?.dispose();
    m.dispose();
  }
}

function updatePawn(v: PawnView, elapsed: number): void {
  const m = v.march;
  const p = m.pose;
  if (m.state === 'marching') {
    // Walk: the group sits on the grounded base edge and the body hangs off it on the far side, so the
    // lean rolls the body up over that edge and the yaw turns it about that edge.
    const R = PAWN_MARCH.pivotOffset;
    v.pivot.position.set(p.contactX, 0, p.contactZ);
    v.body.position.set(-p.side * R, 0, 0);
    v.pivot.rotation.set(0, p.yaw, -p.roll);
  } else if (p.edge === 1) {
    // Stagger and death: pivot on the leading base edge, so the body is shifted back by the offset.
    const off = PAWN_MARCH.pivotOffset;
    v.pivot.position.set(p.x + p.headX * off, p.rise, p.z + p.headZ * off);
    v.body.position.set(0, 0, -off);
    v.pivot.rotation.set(p.tilt, p.yaw, 0);
  } else {
    // Spawning: upright about the base centre.
    v.pivot.position.set(p.x, p.rise, p.z);
    v.body.position.set(0, 0, 0);
    v.pivot.rotation.set(0, p.yaw, 0);
  }
  v.glow.visible = m.state === 'spawning';
  v.eye.visible = p.alpha >= 1;
  setEyeTime(v.body, elapsed);
  for (const mat of v.mats) {
    mat.transparent = p.alpha < 1;
    mat.opacity = p.alpha;
  }
  if (m.reached && !v.reportedReach) {
    v.reportedReach = true;
    counters.reached += 1;
  }
}

function clearAll(): void {
  for (const v of views) disposeView(v);
  views.length = 0;
}

function resetPlayer(): void {
  player.set(ARENA.playerStart.x, 0, ARENA.playerStart.z);
}

// ---------------------------------------------------------------- hits

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
canvas.addEventListener('click', (e) => {
  const rect = canvas.getBoundingClientRect();
  pointer.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointer, camera);
  const meshes: THREE.Object3D[] = [];
  for (const v of views)
    v.pivot.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
  const hit = raycaster.intersectObjects(meshes, false)[0];
  const view = hit?.object.userData.pawn as PawnView | undefined;
  if (!view) return;
  const result = view.march.hit();
  if (result === 'ignored') return;
  counters.hits += 1;
  if (result === 'dying') counters.deaths += 1;
  statusEl.dataset.note = `last hit: ${result}`;
});

// ---------------------------------------------------------------- panel wiring

requireElement<HTMLButtonElement>('spawn').addEventListener('click', () => {
  const n = Number(countSel.value);
  for (let i = 0; i < n; i++) void spawnOne(Number(designSel.value), Number(hpSel.value));
});
requireElement<HTMLButtonElement>('clear').addEventListener('click', clearAll);
requireElement<HTMLButtonElement>('reset').addEventListener('click', resetPlayer);

function updateStatus(): void {
  const alive = views.filter((v) => !v.march.removed).length;
  const staggered = views.filter((v) => v.march.state === 'staggered').length;
  const dying = views.filter((v) => v.march.state === 'dying').length;
  statusEl.textContent =
    `active ${alive}/${PAWN_MARCH.maxActive} · staggered ${staggered} · dying ${dying} · ` +
    `hits ${counters.hits} · destroyed ${counters.deaths} · reached you ${counters.reached}` +
    (statusEl.dataset.note ? `\n${statusEl.dataset.note}` : '');
}

// ---------------------------------------------------------------- loop

const clock = new THREE.Clock();
function frame(): void {
  const dt = Math.min(clock.getDelta(), 0.05);
  movePlayer(dt);
  if (autoBox.checked) {
    autoClock += dt;
    if (autoClock >= AUTO_EVERY) {
      autoClock = 0;
      void spawnOne(1 + Math.floor(Math.random() * 3), Number(hpSel.value));
    }
  }
  for (const v of views) v.march.update(dt, player);
  resolvePawnCollisions(views.map((v) => v.march));
  const elapsed = clock.getElapsedTime();
  for (const v of views) updatePawn(v, elapsed);
  for (let i = views.length - 1; i >= 0; i--) {
    if (views[i]!.march.removed) {
      disposeView(views[i]!);
      views.splice(i, 1);
    }
  }
  orbit.update();
  renderer.render(scene, camera);
  updateStatus();
  requestAnimationFrame(frame);
}
frame();
