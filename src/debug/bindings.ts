import * as THREE from 'three';
import { bodyUniformsOf, type BodyUniforms } from '../fx/body-shading';
import { setDissolve } from '../fx/dissolve';
import { EYE_DEFAULTS } from '../fx/eye-material';
import type { EyeController } from '../fx/eye-state';
import { SPECTRAL_DEFAULTS, spectralUniformsOf } from '../fx/spectral-arm';
import {
  BODY_SHADING,
  FLOOR_TEXTURE,
  FOG,
  GROUND_FOG,
  HOOD_VOID,
  LIGHTS,
  POST,
  ENTRANCE,
  BACKDROP,
  GAZE,
  FLOOR_VARIETY,
  MOSS_LAYER,
  WALL_ACCENT,
  WALL_MIST,
  WALL_TEXTURE,
  WALL_VARIETY,
  type SurfaceScan,
  type SurfaceVariety,
  SPECTRAL_TRAIL,
} from '../game/config';
import { varietyOf, type VarietyUniforms } from '../fx/surface-variety';
import type { Stage } from '../game/stage';
import type { BodhiGaze } from '../fx/gaze';
import type { Backdrop } from '../game/backdrop';
import type { BellSet } from '../game/bell';
import { setScanAnisotropy } from '../game/room';
import type { Entrance } from '../game/entrance';
import type { ChoiceItem, NumberItem, ToggleItem, TuningItem } from './tuning';

/** Figure parts that can dissolve on their own, in the order the menu lists them. */
export const DISSOLVE_PARTS = ['body', 'arm_0', 'arm_1', 'arm_2', 'arm_3', 'arm_4'] as const;

export interface TuningBindings {
  items: TuningItem[];
  onReset: () => void;
}

function eachMaterial(root: THREE.Object3D, visit: (material: THREE.Material) => void): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      visit(material);
    }
  });
}

/**
 * Builds the debug menu items: eyes, dissolve, arm and body shading, the watercolour, the room lights,
 * the ground fog and bloom. Each item writes straight to the uniforms or objects it controls.
 */
export function buildTuningItems(
  figure: THREE.Object3D,
  eyes: EyeController,
  stage: Stage,
  entrance: Promise<Entrance | null> = Promise.resolve(null),
  bells: Promise<BellSet | null> = Promise.resolve(null),
  backdrop: Promise<Backdrop | null> = Promise.resolve(null),
  gaze: BodhiGaze | null = null,
): TuningBindings {
  const arms = figure.children.filter((child) => child.name.startsWith('arm_'));
  const body = figure.getObjectByName('body');
  const partRoots = DISSOLVE_PARTS.map((name) => figure.getObjectByName(name));
  const dissolveAmounts = DISSOLVE_PARTS.map(() => 0);
  let part = 0;

  const eyeOpen: ToggleItem = {
    kind: 'toggle',
    id: 'eye.open',
    label: 'Eyes open',
    value: true,
    defaultValue: true,
    apply: (value) => eyes.setOpen(value ? 1 : 0),
  };
  const eyePulse: NumberItem = {
    kind: 'number',
    id: 'eye.pulse',
    label: 'Eye pulse',
    value: EYE_DEFAULTS.pulse,
    defaultValue: EYE_DEFAULTS.pulse,
    min: 0,
    max: 1,
    step: 0.05,
    apply: (value) => eyes.setPulse(value),
  };

  // The amount applies to the selected part. The part menu moves the amount to that part's value.
  const dissolveAmount: NumberItem = {
    kind: 'number',
    id: 'dissolve.amount',
    label: 'Dissolve amount',
    value: 0,
    defaultValue: 0,
    min: 0,
    max: 1,
    step: 0.05,
    apply: (value) => {
      dissolveAmounts[part] = value;
      const root = partRoots[part];
      if (root !== undefined) setDissolve(root, value);
    },
  };
  const dissolvePart: ChoiceItem = {
    kind: 'choice',
    id: 'dissolve.part',
    label: 'Dissolve part',
    options: DISSOLVE_PARTS,
    index: 0,
    defaultIndex: 0,
    apply: (index) => {
      part = index;
      dissolveAmount.value = dissolveAmounts[index] ?? 0;
    },
  };

  const trailStrength: NumberItem = {
    kind: 'number',
    id: 'arm.trail',
    label: 'Arm watercolour',
    value: SPECTRAL_TRAIL.strength,
    defaultValue: SPECTRAL_TRAIL.strength,
    min: 0,
    max: 1,
    step: 0.05,
    apply: (value) => {
      stage.trail.strength = value;
    },
  };
  const armRim: NumberItem = {
    kind: 'number',
    id: 'arm.rim',
    label: 'Arm rim',
    value: SPECTRAL_DEFAULTS.rimStrength,
    defaultValue: SPECTRAL_DEFAULTS.rimStrength,
    min: 0,
    max: 3,
    step: 0.1,
    apply: (value) => {
      for (const arm of arms) {
        eachMaterial(arm, (material) => {
          const uniforms = spectralUniformsOf(material);
          if (uniforms !== undefined) uniforms.uRimStrength.value = value;
        });
      }
    },
  };

  const bodyNumber = (
    id: string,
    label: string,
    defaultValue: number,
    min: number,
    max: number,
    step: number,
    key: 'uSaturation' | 'uRimStrength' | 'uBreathAmount',
  ): NumberItem => ({
    kind: 'number',
    id,
    label,
    value: defaultValue,
    defaultValue,
    min,
    max,
    step,
    apply: (value) => {
      if (body === undefined) return;
      eachMaterial(body, (material) => {
        const uniforms = bodyUniformsOf(material);
        if (uniforms !== undefined) uniforms[key].value = value;
      });
    },
  });

  const lightNumber = (
    id: string,
    label: string,
    defaultValue: number,
    max: number,
    apply: (value: number) => void,
  ): NumberItem => ({
    kind: 'number',
    id,
    label,
    value: defaultValue,
    defaultValue,
    min: 0,
    max,
    step: 0.1,
    apply,
  });

  const groundFog: NumberItem = {
    kind: 'number',
    id: 'fog.ground',
    label: 'Ground fog',
    value: GROUND_FOG.density,
    defaultValue: GROUND_FOG.density,
    min: 0,
    max: 3,
    step: 0.1,
    apply: (value) => stage.groundFog.setDensity(value),
  };

  const hoodUniforms = (): BodyUniforms[] => {
    const found: BodyUniforms[] = [];
    if (body === undefined) return found;
    eachMaterial(body, (material) => {
      const uniforms = bodyUniformsOf(material);
      if (uniforms !== undefined) found.push(uniforms);
    });
    return found;
  };
  const hoodNumber = (
    id: string,
    label: string,
    defaultValue: number,
    min: number,
    key: 'uHoodWidth' | 'uHoodHeight' | 'uHoodDepth' | 'uHoodLift',
  ): NumberItem => ({
    kind: 'number',
    id,
    label,
    value: defaultValue,
    defaultValue,
    min,
    max: 0.4,
    step: 0.005,
    apply: (value) => {
      for (const uniforms of hoodUniforms()) uniforms[key].value = value;
    },
  });
  const hoodItems: TuningItem[] = [
    {
      kind: 'toggle',
      id: 'hood.void',
      label: 'Hood void',
      value: true,
      defaultValue: true,
      apply: (value) => {
        for (const uniforms of hoodUniforms()) uniforms.uHoodOn.value = value ? 1 : 0;
      },
    },
    hoodNumber('hood.width', 'Hood void width', HOOD_VOID.width, 0, 'uHoodWidth'),
    hoodNumber('hood.height', 'Hood void height', HOOD_VOID.height, 0, 'uHoodHeight'),
    hoodNumber('hood.depth', 'Hood void depth', HOOD_VOID.depth, 0, 'uHoodDepth'),
    hoodNumber('hood.lift', 'Hood void lift', HOOD_VOID.lift, -0.4, 'uHoodLift'),
  ];

  const items: TuningItem[] = [
    eyeOpen,
    {
      kind: 'action',
      id: 'eye.flash',
      label: 'Flash all eyes',
      run: () => eyes.hitAll(),
    },
    eyePulse,
    dissolvePart,
    dissolveAmount,
    {
      kind: 'action',
      id: 'dissolve.reset',
      label: 'Restore all parts',
      run: () => {
        dissolveAmounts.fill(0);
        for (const root of partRoots) if (root !== undefined) setDissolve(root, 0);
        dissolveAmount.value = 0;
      },
    },
    trailStrength,
    armRim,
    ...hoodItems,
    bodyNumber(
      'body.saturation',
      'Body saturation',
      BODY_SHADING.saturation,
      0,
      1,
      0.05,
      'uSaturation',
    ),
    bodyNumber('body.rim', 'Body rim', BODY_SHADING.rimStrength, 0, 2, 0.1, 'uRimStrength'),
    bodyNumber(
      'body.breath',
      'Body breath',
      BODY_SHADING.breathAmount,
      0,
      0.05,
      0.002,
      'uBreathAmount',
    ),
    lightNumber('light.ambient', 'Ambient light', LIGHTS.ambient.intensity, 2, (value) => {
      stage.lights.ambient.intensity = value;
    }),
    lightNumber('light.rim', 'Rim light', LIGHTS.rim.intensity, 4, (value) => {
      stage.lights.rim.intensity = value;
    }),
    groundFog,
    {
      kind: 'number',
      id: 'post.bloom',
      label: 'Bloom',
      value: POST.bloomIntensity,
      defaultValue: POST.bloomIntensity,
      min: 0,
      max: 3,
      step: 0.1,
      apply: (value) => stage.setBloomIntensity(value),
    },
  ];

  const onReset = (): void => {
    dissolveAmounts.fill(0);
    for (const root of partRoots) if (root !== undefined) setDissolve(root, 0);
  };
  items.unshift(
    ...performanceItems(stage),
    ...arenaItems(stage),
    ...entranceItems(entrance),
    ...bellItems(bells),
    ...backdropItems(backdrop),
    ...gazeItems(gaze),
  );
  // Last: print every value, so a look dialled in here can be copied into config.ts.
  items.push({
    kind: 'action',
    id: 'debug.log',
    label: 'Log values (console + clipboard)',
    run: () => {
      const values: Record<string, number | boolean | string> = {};
      for (const item of items) {
        if (item.kind === 'number' || item.kind === 'toggle') values[item.id] = item.value;
        else if (item.kind === 'choice') values[item.id] = item.options[item.index] ?? '';
      }
      const text = JSON.stringify(values, null, 2);
      console.info('debug values', text);
      void navigator.clipboard?.writeText(text).catch(() => undefined);
    },
  });
  return { items, onReset };
}

/** Cool and warm ends for the warmth controls: -1 is colder, +1 amber, 0 the colour as set. */
const COLD = new THREE.Color(0x8fb0ff);
const WARM = new THREE.Color(0xffb36b);

/** A colour shifted toward cold (negative) or warm (positive) by `warmth`, -1 to 1. */
export function warmed(base: THREE.ColorRepresentation, warmth: number): THREE.Color {
  const colour = new THREE.Color(base);
  const t = Math.min(1, Math.max(-1, warmth));
  return t >= 0 ? colour.lerp(WARM, t) : colour.lerp(COLD, -t);
}

/**
 * Arena look (layout work): the room fog, the overhead key light's strength and warmth, the
 * ambient's warmth, exposure, and brightness, normal and AO for the floor, walls and accents.
 * Listed first.
 */
function arenaItems(stage: Stage): TuningItem[] {
  const number = (
    id: string,
    label: string,
    defaultValue: number,
    min: number,
    max: number,
    step: number,
    apply: (value: number) => void,
  ): NumberItem => ({
    kind: 'number',
    id,
    label,
    value: defaultValue,
    defaultValue,
    min,
    max,
    step,
    apply,
  });
  const varietyFor = (mesh: string): VarietyUniforms | undefined => {
    const found = stage.scene.getObjectByName(mesh);
    return found instanceof THREE.Mesh && found.material instanceof THREE.Material
      ? varietyOf(found.material)
      : undefined;
  };
  /** Offset tiling, macro variation and weathering for one patched surface. */
  const variety = (
    key: string,
    label: string,
    mesh: string,
    settings: SurfaceVariety,
  ): TuningItem[] => {
    const set = (name: keyof VarietyUniforms, value: number): void => {
      const uniforms = varietyFor(mesh);
      if (uniforms) (uniforms[name] as { value: number }).value = value;
    };
    const items: TuningItem[] = [
      {
        kind: 'toggle',
        id: `arena.${key}Tiling`,
        label: `${label} offset tiling`,
        value: settings.tiling,
        defaultValue: settings.tiling,
        apply: (on) => set('uTileOn', on ? 1 : 0),
      },
      number(
        `arena.${key}TileBlend`,
        `${label} tile blend`,
        settings.tileBlend,
        0.02,
        0.5,
        0.02,
        (v) => set('uTileBlend', v),
      ),
      number(
        `arena.${key}TileCells`,
        `${label} tile regions`,
        settings.tileCells,
        0.1,
        2,
        0.05,
        (v) => set('uTileCells', v),
      ),
      number(`arena.${key}Macro`, `${label} variation`, settings.macroStrength, 0, 1, 0.05, (v) =>
        set('uMacroStrength', v),
      ),
      number(
        `arena.${key}MacroScale`,
        `${label} variation size (m)`,
        settings.macroScale,
        1,
        30,
        0.5,
        (v) => set('uMacroScale', v),
      ),
      number(
        `arena.${key}MossReach`,
        settings.moss === 'wall' ? `${label} moss height (m)` : `${label} moss reach (m)`,
        settings.mossReach,
        0,
        8,
        0.1,
        (v) => set('uMossReach', v),
      ),
      number(`arena.${key}Grime`, `${label} grime`, settings.grime, 0, 1, 0.05, (v) =>
        set('uGrime', v),
      ),
    ];
    if (settings.moss === 'wall') {
      items.push(
        number(
          `arena.${key}MossPatches`,
          `${label} moss patches`,
          settings.mossPatches,
          0,
          1,
          0.05,
          (v) => set('uMossPatches', v),
        ),
        number(`arena.${key}Streaks`, `${label} streaks`, settings.streaks, 0, 1, 0.05, (v) =>
          set('uStreaks', v),
        ),
      );
    }
    return items;
  };
  /** Brightness, normal and AO for one scanned surface, found by its mesh name. */
  const surface = (key: string, label: string, mesh: string, scan: SurfaceScan): NumberItem[] => {
    const material = (): THREE.MeshStandardMaterial | null => {
      const found = stage.scene.getObjectByName(mesh);
      return found instanceof THREE.Mesh && found.material instanceof THREE.MeshStandardMaterial
        ? found.material
        : null;
    };
    const tint = new THREE.Color(scan.tint);
    const level = Math.max(tint.r, tint.g, tint.b);
    return [
      number(`arena.${key}Brightness`, `${label} brightness`, level, 0, 1, 0.02, (value) => {
        // Keeps the tint's hue and sets its brightness.
        material()
          ?.color.copy(tint)
          .multiplyScalar(value / Math.max(1e-3, level));
      }),
      number(`arena.${key}Normal`, `${label} normal`, scan.normalScale, 0, 3, 0.1, (value) => {
        material()?.normalScale.setScalar(value);
      }),
      number(`arena.${key}Ao`, `${label} AO`, scan.aoIntensity, 0, 2, 0.1, (value) => {
        const found = material();
        if (found) found.aoMapIntensity = value;
      }),
    ];
  };
  return [
    number('arena.fog', 'Room fog density', FOG.density, 0, 0.06, 0.001, (value) => {
      stage.fog.density = value;
    }),
    number('arena.keyStrength', 'Overhead light', LIGHTS.key.intensity, 0, 8, 0.1, (value) => {
      stage.lights.key.intensity = value;
    }),
    number('arena.keyWarmth', 'Overhead warmth', 0, -1, 1, 0.05, (value) => {
      stage.lights.key.color.copy(warmed(LIGHTS.key.colour, value));
    }),
    number('arena.ambientWarmth', 'Ambient warmth', 0, -1, 1, 0.05, (value) => {
      stage.lights.ambient.color.copy(warmed(LIGHTS.ambient.colour, value));
    }),
    number('arena.exposure', 'Exposure', POST.exposure, 0.2, 3, 0.05, (value) =>
      stage.setExposure(value),
    ),
    ...surface('floor', 'Floor', 'floor', FLOOR_TEXTURE),
    ...variety('floor', 'Floor', 'floor', FLOOR_VARIETY),
    ...surface('wall', 'Wall', 'wall_back', WALL_TEXTURE),
    ...variety('wall', 'Wall', 'wall_back', WALL_VARIETY),
    number('arena.mossScale', 'Moss scale (m)', MOSS_LAYER.tileMetres, 0.1, 3, 0.05, (value) => {
      for (const mesh of ['floor', 'wall_back']) {
        const uniforms = varietyFor(mesh);
        if (uniforms) uniforms.uMossTile.value = value;
      }
    }),
    ...surface('accent', 'Accent', 'wall_accent', WALL_ACCENT.scan),
    number('arena.mistAmount', 'Wall mist', WALL_MIST.amount, 0, 1, 0.05, (v) =>
      stage.groundFog.setMist('uMistAmount', v),
    ),
    number('arena.mistReach', 'Wall mist reach (m)', WALL_MIST.reach, 0.2, 10, 0.1, (v) =>
      stage.groundFog.setMist('uMistReach', v),
    ),
    number('arena.mistHeight', 'Wall mist height (m)', WALL_MIST.height, 0.5, 18, 0.5, (v) =>
      stage.groundFog.setMist('uMistHeight', v),
    ),
    number('arena.mistScale', 'Wall mist size', WALL_MIST.scale, 0.05, 2, 0.05, (v) =>
      stage.groundFog.setMist('uMistScale', v),
    ),
    number('arena.fadeStart', 'Wall fade start (m)', WALL_MIST.fadeStart, 0, 18, 0.5, (v) =>
      stage.groundFog.setMist('uFadeStart', v),
    ),
    number('arena.fadeEnd', 'Wall fade end (m)', WALL_MIST.fadeEnd, 0.5, 20, 0.5, (v) =>
      stage.groundFog.setMist('uFadeEnd', v),
    ),
  ];
}

/** Bodhi's gaze: on or off, and how far the neck may twist (the eyes make up the rest). */
function gazeItems(gaze: BodhiGaze | null): TuningItem[] {
  if (gaze === null) return [];
  return [
    {
      kind: 'toggle',
      id: 'gaze.on',
      label: 'Bodhi follows the player',
      value: GAZE.on,
      defaultValue: GAZE.on,
      apply: (on) => {
        gaze.enabled = on;
      },
    },
    {
      kind: 'number',
      id: 'gaze.yawLimit',
      label: 'Neck twist limit (deg)',
      value: GAZE.yawLimitDeg,
      defaultValue: GAZE.yawLimitDeg,
      min: 0,
      max: 120,
      step: 5,
      apply: (value) => {
        gaze.yawLimitDeg = value;
      },
    },
  ];
}

/** The backdrop's size, height off the floor, facing (half turns) and whether the fog dims it. */
function backdropItems(backdrop: Promise<Backdrop | null>): TuningItem[] {
  let height: number = BACKDROP.height;
  let bottom: number = BACKDROP.bottom;
  let turn = Math.round(BACKDROP.yaw / Math.PI) % 2;
  const replace = (): void => {
    void backdrop.then((found) => found?.place(height, bottom, turn * Math.PI));
  };
  return [
    {
      kind: 'number',
      id: 'arena.backdropHeight',
      label: 'Backdrop height (m)',
      value: BACKDROP.height,
      defaultValue: BACKDROP.height,
      min: 8,
      max: 24,
      step: 0.5,
      apply: (value) => {
        height = value;
        replace();
      },
    },
    {
      kind: 'number',
      id: 'arena.backdropBottom',
      label: 'Backdrop section above floor (m)',
      value: BACKDROP.bottom,
      defaultValue: BACKDROP.bottom,
      min: 0,
      max: 10,
      step: 0.5,
      apply: (value) => {
        bottom = value;
        replace();
      },
    },
    {
      kind: 'choice',
      id: 'arena.backdropTurn',
      label: 'Backdrop facing (deg)',
      options: ['0', '180'],
      index: turn,
      defaultIndex: turn,
      apply: (index) => {
        turn = index;
        replace();
      },
    },
    {
      kind: 'toggle',
      id: 'arena.backdropFog',
      label: 'Fog dims backdrop',
      value: BACKDROP.fog,
      defaultValue: BACKDROP.fog,
      apply: (on) => {
        void backdrop.then((found) => found?.setFog(on));
      },
    },
  ];
}

/** Test pushes for the bells, so the swing can be judged without shooting: toward the far wall. */
function bellItems(bells: Promise<BellSet | null>): TuningItem[] {
  const push = (index: number): void => {
    void bells.then((set) => set?.bells[index]?.nudge(new THREE.Vector3(0, 0, -1)));
  };
  return [0, 1].map((index) => ({
    kind: 'action' as const,
    id: `arena.bell${index}`,
    label: `Ring bell ${index + 1} (test push)`,
    run: () => push(index),
  }));
}

/** Entrance placement: how deep it sits in the wall, and which way it faces (quarter turns). */
function entranceItems(entrance: Promise<Entrance | null>): TuningItem[] {
  let embed: number = ENTRANCE.embed;
  let turn = 0;
  const turns = [0, 90, 180, 270];
  const startTurn = Math.round((((((ENTRANCE.yaw * 180) / Math.PI) % 360) + 360) % 360) / 90) % 4;
  turn = startTurn;
  const replace = (): void => {
    void entrance.then((found) => found?.place(embed, ((turns[turn] ?? 0) * Math.PI) / 180));
  };
  return [
    {
      kind: 'number',
      id: 'arena.entranceEmbed',
      label: 'Entrance in wall',
      value: ENTRANCE.embed,
      defaultValue: ENTRANCE.embed,
      min: 0,
      max: 1,
      step: 0.05,
      apply: (value) => {
        embed = value;
        replace();
      },
    },
    {
      kind: 'choice',
      id: 'arena.entranceTurn',
      label: 'Entrance facing (deg)',
      options: turns.map(String),
      index: startTurn,
      defaultIndex: startTurn,
      apply: (index) => {
        turn = index;
        replace();
      },
    },
  ];
}

/**
 * Performance testing: the render scale (auto is dynamic resolution, or fixed) and the key
 * light's shadow, so each can be switched off to see what it costs in the frame readout.
 */
export function performanceItems(stage: Stage): TuningItem[] {
  const scales = ['auto', '100', '85', '70', '60', '50'];
  return [
    {
      kind: 'choice',
      id: 'perf.renderScale',
      label: 'Render scale (%)',
      options: scales,
      index: 0,
      defaultIndex: 0,
      apply: (index) => {
        const choice = scales[index] ?? 'auto';
        stage.autoResolution = choice === 'auto';
        if (choice !== 'auto') stage.setResolutionScale(Number(choice) / 100);
      },
    },
    {
      kind: 'choice',
      id: 'perf.anisotropy',
      label: 'Texture filtering (x)',
      options: ['1', '2', '4', '8', '16'],
      index: 2,
      defaultIndex: 2,
      apply: (index) =>
        setScanAnisotropy(stage.room, Number(['1', '2', '4', '8', '16'][index] ?? 4)),
    },
    {
      kind: 'choice',
      id: 'perf.msaa',
      label: 'Antialiasing samples',
      options: ['0', '2', '4'],
      index: 2,
      defaultIndex: 2,
      apply: (index) => stage.setMultisampling(Number(['0', '2', '4'][index] ?? 4)),
    },
    {
      kind: 'choice',
      id: 'perf.fogResolution',
      label: 'Fog resolution (%)',
      options: ['100', '50', '25'],
      index: 1,
      defaultIndex: 1,
      apply: (index) =>
        stage.groundFog.setResolution(Number(['100', '50', '25'][index] ?? 50) / 100),
    },
    {
      kind: 'toggle',
      id: 'perf.fog',
      label: 'Ground fog and wall mist',
      value: true,
      defaultValue: true,
      apply: (on) => stage.setSceneEffectsEnabled(on),
    },
    {
      kind: 'toggle',
      id: 'perf.shadows',
      label: 'Shadows',
      value: true,
      defaultValue: true,
      apply: (on) => {
        stage.lights.key.castShadow = on;
      },
    },
  ];
}
