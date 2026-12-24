/**
 * Debug page for Bodhi's revival (M7.6). Open /revival-clips.html in dev. Not part of the game build.
 *
 * The game's own room, lights, fog, bloom and Bodhi, with the revival on a timeline: play it, drag
 * it to any moment, slow it down, or hold the orb at full size while tuning. The sliders are REVIVAL
 * and VORTEX (src/game/config.ts). What is set is kept in this browser; "Copy settings" puts it on
 * the clipboard, for config.ts.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BodhiArmRig } from '../actors/bodhi-arm-rig';
import { BodhiArms } from '../actors/bodhi-arms';
import type { BodhiBody } from '../actors/bodhi-body';
import { QUALITY_PROFILES } from '../core/quality';
import { setBodyTime } from '../fx/body-shading';
import { applyDissolve } from '../fx/dissolve';
import { setEyeTime } from '../fx/eye-material';
import { EyeController } from '../fx/eye-state';
import { BodhiGaze } from '../fx/gaze';
import { revivalAt, revivalTimes } from '../fx/revival';
import { MAX_DRIVERS } from '../fx/vortex';
import { loadBackdrop } from '../game/backdrop';
import { BodhiRevival } from '../game/bodhi-revival';
import { BODHI, REVIVAL, ROOM, VORTEX } from '../game/config';
import { ARM_COUNT } from '../game/figure-urls';
import { loadFigure } from '../game/figure';
import { Stage } from '../game/stage';

// Renamed when the pause came in and the orb's growth was counted anew: older timings do not fit.
const STORE = 'bodhi-revival-settings-2';
/** Seconds he sits whole before it starts over, when it loops. */
const LOOP_REST = 1.5;

function element<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const canvas = element<HTMLCanvasElement>('view');
const statusEl = element('status');
const scrub = element<HTMLInputElement>('scrub');
const phasesEl = element('phases');

const stage = new Stage(canvas, QUALITY_PROFILES.high);
const { camera } = stage;

const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true;
orbit.maxDistance = 45;
const VIEWS = {
  Player: { from: [0.6, 2, 14], to: [0, 3.4, -20], fov: 35 },
  Near: { from: [-1, 2, -4], to: [0, 3.6, -20], fov: 45 },
  Side: { from: [15, 5, -10], to: [0, 3, -20], fov: 40 },
  Above: { from: [6, 13, 4], to: [0, 1, -17], fov: 45 },
} as const;
function look(view: keyof typeof VIEWS): void {
  const { from, to, fov } = VIEWS[view];
  camera.fov = fov;
  camera.updateProjectionMatrix();
  camera.position.fromArray(from);
  orbit.target.fromArray(to);
  orbit.update();
}
look('Player');

function resize(): void {
  stage.resize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- Bodhi

interface Bodhi {
  figure: THREE.Group;
  body: BodhiBody;
  rigs: BodhiArmRig[];
  arms: BodhiArms;
  revival: BodhiRevival;
  eyes: EyeController;
  gaze: BodhiGaze;
}

/** Loads and places him as the game does (src/main.ts). */
async function loadBodhi(): Promise<Bodhi> {
  const [{ figure, body }, rigs] = await Promise.all([
    loadFigure(),
    Promise.all(Array.from({ length: ARM_COUNT }, (_, k) => BodhiArmRig.load(k))),
  ]);
  const scale = (rigs[2]?.manifest['laser'] as { game_scale?: number } | undefined)?.game_scale;
  if (!scale) throw new Error('arm 2 manifest has no laser.game_scale: cannot scale Bodhi');
  figure.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(body.root);
  const centre = box.getCenter(new THREE.Vector3());
  figure.scale.setScalar(scale);
  figure.position.set(
    BODHI.position.x - centre.x * scale,
    ROOM.floorY - box.min.y * scale,
    BODHI.position.z - centre.z * scale,
  );
  for (const rig of rigs) {
    rig.measureFrame = figure;
    applyDissolve(rig.root);
    figure.add(rig.root);
  }
  // The watercolour behind his arms, as in the game.
  stage.trail.shield(figure);
  for (const rig of rigs) stage.trail.track(rig);
  stage.scene.add(figure);
  body.gazeDrivesHood = true;
  return {
    figure,
    body,
    rigs,
    arms: new BodhiArms(rigs),
    revival: new BodhiRevival(stage, body.root, rigs),
    eyes: new EyeController(figure),
    gaze: new BodhiGaze(figure),
  };
}

const [bodhi] = await Promise.all([loadBodhi(), loadBackdrop(stage.scene), stage.roomReady]);
const { vortex, timing } = bodhi.revival;

// ---------------------------------------------------------------- time

let time = 0;
let playing = true;
let rate = 1;
let loop = true;
/** Keeps the orb at full size, still turning, for tuning its look. */
let held = false;
let heldFor = 0;
let clock = 0;
/** The moment last drawn: after a jump along the timeline, the arms' paint starts afresh. */
let drawn = 0;

/** One frame: `dt` real seconds for Bodhi's idle; the revival itself comes from `time` alone. */
function frame(dt: number): void {
  const at = revivalTimes(timing);
  if (held) {
    time = at.swell - 0.001;
    heldFor += dt * rate;
  } else if (playing) {
    time += dt * rate;
    if (time > at.end + LOOP_REST) {
      if (loop) time = 0;
      else {
        time = at.end + LOOP_REST;
        playing = false;
      }
    }
  }
  clock += dt;
  if (Math.abs(time - drawn) > 0.3) stage.trail.reset();
  drawn = time;
  stage.trail.advance(dt);
  const { figure, body, arms, revival, eyes, gaze } = bodhi;
  revival.undo();
  arms.update(dt);
  body.update(dt);
  figure.updateMatrixWorld(true);
  revival.pose(time, heldFor);
  gaze.setHeadFrame(body.headFrame);
  gaze.update(dt, camera.position);
  // In the game too, his palms stay shut until the fight goes on.
  eyes.setGuard(time > timing.fall && time < at.end ? [] : undefined);
  eyes.update(dt);
  setEyeTime(figure, clock);
  setBodyTime(figure, clock);
  stage.groundFog.setTime(clock);
}

// ---------------------------------------------------------------- controls

type Values = Record<string, number>;
type Row = readonly [
  key: string,
  name: string,
  hint: string,
  min: number,
  max: number,
  step: number,
];

const vortexValues = vortex.settings as Values;
const timingValues = timing as Values;
const GROUPS: ReadonlyArray<{ title: string; values: Values; open?: boolean; rows: Row[] }> = [
  {
    title: 'Vortex',
    values: vortexValues,
    open: true,
    rows: [
      [
        'drivers',
        'Vortices',
        'How many vortices are in motion, each about its own axis',
        1,
        MAX_DRIVERS,
        1,
      ],
      ['spin', 'Speed', 'Turns a second when the orb starts', 0, 1, 0.01],
      ['windUp', 'Wind-up', 'How many times faster it turns by the burst', 1, 10, 0.1],
      ['variety', 'Speed variety', 'How differently the vortices turn', 0, 1, 0.02],
      ['counter', 'Counter-turning', 'Share of the vortices that turn the other way', 0, 1, 0.05],
      ['tilt', 'Planes', '0 puts them all in one plane, 1 spreads them every way', 0, 1, 0.02],
      ['wander', 'Tumble', 'How fast the axes themselves drift', 0, 2, 0.05],
      ['depth', 'Layer depth', 'How deep the painted shells are stacked', 0.02, 0.8, 0.02],
      ['band', 'Band width', 'How much of its shell each vortex paints', 0, 1, 0.02],
      ['twist', 'Twist', 'Slants the streaks into spirals', -2, 2, 0.05],
      ['streaks', 'Fine streaks', 'How finely the paint is divided', 0.2, 4, 0.05],
      ['rings', 'Ring reach', 'How far the spiral rings reach past the orb (1 none)', 1, 4, 0.05],
      ['winding', 'Ring winding', 'How tightly the rings are wound', -2, 2, 0.05],
    ],
  },
  {
    title: 'Paint',
    values: vortexValues,
    rows: [
      ['coverage', 'Coverage', 'How much of the orb is painted', 0.2, 1, 0.01],
      ['opacity', 'Opacity', 'How solid the paint is', 0, 1, 0.02],
      ['core', 'Solid middle', 'Under 1, Bodhi shows through', 0, 1, 0.02],
      ['glow', 'Vividness', 'How bright it is against the dark', 0, 2, 0.01],
      ['lines', 'Border lines', 'The fine contour lines', 0, 1, 0.02],
      ['grain', 'Paper grain', 'How much paper shows through', 0, 1, 0.02],
      ['fray', 'Broken edges', '0 is a clean ball, 1 is ragged', 0, 1.5, 0.02],
      ['dissolve', 'Dissolve', '0 fades evenly, 1 breaks up in patches', 0, 1, 0.02],
    ],
  },
  {
    title: 'Burst and flood',
    values: vortexValues,
    rows: [
      ['fling', 'Fling', 'How far the shells fly, in orb widths', 0, 15, 0.1],
      ['flash', 'Flash', 'How bright the burst is', 0, 5, 0.05],
      ['floodReach', 'Flood reach', 'How far the paint runs, in metres', 0, 60, 1],
      ['floodOpacity', 'Flood opacity', 'How solid the flood is', 0, 1, 0.02],
      ['lobes', 'Flood lobes', 'How ragged its border is', 0, 1, 0.02],
    ],
  },
  {
    title: 'Timing',
    values: timingValues,
    rows: [
      ['fall', 'Coming apart', 'Seconds he takes to dissolve', 0.2, 4, 0.05],
      ['pause', 'Pause', 'Seconds with nothing left of him, before the orb', 0, 8, 0.05],
      ['gather', 'Growing', 'Seconds the orb takes to close over him', 0.3, 8, 0.05],
      ['swell', 'Straining', 'Seconds it holds before the burst', 0.1, 3, 0.05],
      ['burst', 'Burst', 'Seconds until the middle has cleared', 0.1, 2, 0.05],
      ['flood', 'Flood', 'Seconds the paint takes to run and dry', 0.3, 8, 0.05],
      ['size', 'Orb size', 'Its radius, in metres', 1, 9, 0.1],
      ['height', 'Orb height', 'Its middle, in metres over the floor', 0, 7, 0.1],
      ['pulse', 'Throb', 'How hard it throbs', 0, 0.2, 0.005],
      ['strain', 'Swell', 'How much it swells before the burst', -0.3, 0.6, 0.01],
      ['armStart', 'Arms start', '0 as the straining starts, 1 at the burst', 0, 3, 0.05],
      ['armSeconds', 'Arm growth', 'Seconds an arm takes to grow out', 0.2, 4, 0.05],
      ['armStagger', 'Arm stagger', 'Seconds between one arm and the next', 0, 0.6, 0.01],
    ],
  },
];
const COLOURS = [
  ['paleColour', 'Paint'],
  ['lineColour', 'Lines'],
] as const;

const refresh: Array<() => void> = [];
const chosen = (): { vortex: Values; revival: Values } => ({
  vortex: { ...vortexValues },
  revival: { ...timingValues },
});
function save(): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(chosen()));
  } catch {
    // Storage is off: the settings last until the page is closed.
  }
}
function restore(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<
      Record<'vortex' | 'revival', Values>
    >;
    for (const [into, from] of [
      [vortexValues, saved.vortex],
      [timingValues, saved.revival],
    ] as const)
      for (const key of Object.keys(into)) {
        const value = from?.[key];
        if (typeof value === 'number' && Number.isFinite(value)) into[key] = value;
      }
  } catch {
    // Not ours: the settings stay as they are.
  }
}
restore();

function button(parent: HTMLElement, text: string, act: (self: HTMLButtonElement) => void): void {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = text;
  el.addEventListener('click', () => {
    act(el);
    el.blur();
  });
  parent.append(el);
}

function check(parent: HTMLElement, text: string, on: boolean, act: (on: boolean) => void): void {
  const label = document.createElement('label');
  label.className = 'row';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = on;
  input.addEventListener('change', () => act(input.checked));
  label.append(text, input);
  parent.append(label);
}

function slider(parent: HTMLElement, values: Values, row: Row, changed: () => void): void {
  const [key, name, hint, min, max, step] = row;
  const label = document.createElement('label');
  label.className = 'slider';
  label.title = hint;
  const text = document.createElement('span');
  text.textContent = name;
  const value = document.createElement('output');
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', min, max, step, name: key });
  const show = (): void => {
    input.value = String(values[key]);
    value.textContent = String(Number((values[key] ?? 0).toFixed(3)));
  };
  input.addEventListener('input', () => {
    values[key] = Number(input.value);
    show();
    changed();
  });
  label.append(text, value, input);
  parent.append(label);
  refresh.push(show);
  show();
}

const phaseMarks = new Map<string, HTMLSpanElement>();
/** Lays the phases out along the timeline, to scale. */
function layTimeline(): void {
  const { fall, pause, gather, swell, burst, flood, end } = revivalTimes(timing);
  const spans = [
    ['fall', 'comes apart', pause - fall],
    ['pause', 'pause', gather - pause],
    ['gather', 'orb grows', swell - gather],
    ['swell', 'strains', burst - swell],
    ['burst', 'burst', flood - burst],
    ['flood', 'flood dries', end - flood],
    ['rest', 'whole', LOOP_REST],
  ] as const;
  phaseMarks.clear();
  phasesEl.replaceChildren(
    ...spans.map(([key, name, seconds]) => {
      const span = document.createElement('span');
      span.textContent = name;
      span.style.flex = `${seconds} 0 0`;
      phaseMarks.set(key, span);
      return span;
    }),
  );
  scrub.max = String(end + LOOP_REST);
}

function buildControls(): void {
  const controls = element('controls');
  button(controls, 'Play from start', () => {
    time = 0;
    playing = true;
  });
  button(controls, 'Pause / go on', () => {
    playing = !playing;
  });
  check(controls, 'Hold the orb at full size', held, (on) => {
    held = on;
    heldFor = 0;
  });
  check(controls, 'Loop', loop, (on) => {
    loop = on;
  });
  const own: Values = { rate };
  slider(
    controls,
    own,
    ['rate', 'Playback speed', 'For looking closely; not part of the settings', 0.1, 2, 0.05],
    () => {
      rate = own.rate ?? 1;
    },
  );
  const views = document.createElement('div');
  views.append('Camera (drag to turn, wheel to zoom):', document.createElement('br'));
  for (const view of Object.keys(VIEWS) as Array<keyof typeof VIEWS>)
    button(views, view, () => look(view));
  controls.append(views);

  const sliders = element('sliders');
  for (const { title, values, open, rows } of GROUPS) {
    const group = document.createElement('details');
    group.open = open ?? false;
    const summary = document.createElement('summary');
    summary.textContent = title;
    group.append(summary);
    for (const row of rows)
      slider(group, values, row, () => {
        if (values === timingValues) layTimeline();
        save();
      });
    if (title === 'Paint')
      for (const [key, name] of COLOURS) {
        const label = document.createElement('label');
        label.className = 'row';
        const input = document.createElement('input');
        input.type = 'color';
        const show = (): void => {
          input.value = `#${(vortexValues[key] ?? 0).toString(16).padStart(6, '0')}`;
        };
        input.addEventListener('input', () => {
          vortexValues[key] = parseInt(input.value.slice(1), 16);
          save();
        });
        label.append(name, input);
        group.append(label);
        refresh.push(show);
        show();
      }
    sliders.append(group);
  }
  button(sliders, 'Reset', () => {
    Object.assign(vortexValues, VORTEX);
    Object.assign(timingValues, REVIVAL);
    for (const show of refresh) show();
    layTimeline();
    save();
  });
  button(sliders, 'Copy settings', (self) => {
    const done = (text: string): void => {
      self.textContent = text;
      setTimeout(() => (self.textContent = 'Copy settings'), 1500);
    };
    navigator.clipboard.writeText(JSON.stringify(chosen(), null, 2)).then(
      () => done('Copied'),
      () => done('Could not copy'),
    );
  });
  scrub.addEventListener('input', () => {
    playing = false;
    time = Number(scrub.value);
  });
  window.addEventListener('keydown', (event) => {
    if (event.repeat) return;
    if (event.key.toLowerCase() === 't') {
      const panel = element('panel');
      panel.hidden = !panel.hidden;
      element('timeline').hidden = panel.hidden;
    } else if (event.key === ' ') {
      event.preventDefault();
      playing = !playing;
    }
  });
  layTimeline();
}
buildControls();

// ---------------------------------------------------------------- loop

let last = performance.now();
let frames = 0;
let since = last;
let running = true;
function tick(now: number): void {
  if (!running) return;
  frame(Math.min(0.1, (now - last) / 1000));
  last = now;
  orbit.update();
  stage.render();
  scrub.value = String(time);
  const { phase } = revivalAt(time, timing);
  const current = time >= revivalTimes(timing).end ? 'rest' : phase;
  for (const [key, span] of phaseMarks) span.classList.toggle('on', key === current);
  frames += 1;
  if (now - since >= 1000) {
    const fps = Math.round((frames * 1000) / (now - since));
    statusEl.textContent = `${fps} frames a second\nSpace pauses, T hides the panels`;
    frames = 0;
    since = now;
  }
  requestAnimationFrame(tick);
}

last = performance.now();
requestAnimationFrame(tick);

/** For checks from the console or a script. */
(window as unknown as Record<string, unknown>).__revival = {
  stop: () => (running = false),
  seek: (to: number, dt = 1 / 60) => {
    playing = false;
    time = to;
    frame(dt);
  },
  render: () => stage.render(),
  look,
  hold: (on: boolean, seconds = 0) => {
    held = on;
    heldFor = seconds;
  },
  vortex,
  timing,
  stage,
  bodhi,
};
