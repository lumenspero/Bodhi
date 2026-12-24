import type { QualityTier } from '../core/quality';

/**
 * The debug panel in the game (keys 1 to 7: render settings, "Defeat Bodhi" and so on). Off in what
 * is published; set it to true to work on the game. The clip pages (*-clips.html) keep their own.
 */
export const DEBUG_PANEL: boolean = false;

/**
 * Bounds of the full figure (body plus arms) in glTF space, from the M0.1 audit.
 * The body-only mesh bottoms out at about the same y, so the floor sits on the feet.
 */
export const BODY_BOUNDS = {
  min: [-0.9521, -0.9014, -0.3689] as const,
  max: [0.9507, 0.9033, 0.3705] as const,
};

/**
 * The room is the 50 m arena: its walls stand at the arena's edge, so Branch can walk up to them
 * (ARENA keeps him `margin` off). The floor is at y 0: Bodhi and Branch both stand on it. The
 * walls clear Bodhi's 10 m top arm. `depth` is the half depth.
 */
export const ROOM = {
  floorY: 0,
  halfWidth: 25,
  depth: 25,
  wallHeight: 18,
  floorColour: 0x0d0d10,
  wallColour: 0x08080b,
} as const;

/**
 * Shots fired one after another. The release clip is 0.73 s long, but the arrow leaves at 0.09 s;
 * when the next shot is already queued, it takes over once this share of the release has played
 * (the rest is only follow-through), blending over `chainFade` seconds. Without a queued shot the
 * release plays out and the upper body rejoins the legs over `recoverFade`.
 */
export const SHOT = {
  /**
   * How much faster the hip-fire draw (`nock_draw`, 1.07 s) plays. The arrow is on the string from
   * 15% and the hand then pulls slowly from 55% to the end, which read as a gap before the shot.
   */
  drawSpeed: 1.5,
  chainFrom: 0.45,
  chainFade: 0.1,
  recoverFade: 0.15,
} as const;

/** The bow in hand: how long after the last aim or shot Branch puts it on his back. */
export const BOW = {
  stowAfterSeconds: 3,
} as const;

/**
 * Texture filtering on the room's scans. 16x anisotropy reads up to 16 samples per fetch at
 * grazing angles, and the surface shader makes up to ~20 fetches per pixel; 4x looks the same on
 * stone and costs far less.
 */
export const SCAN_ANISOTROPY = 4;

/** A Megascans surface: its maps under public/textures (git-ignored) and how it is lit. */
export interface SurfaceScan {
  readonly dir: string;
  readonly maps: {
    readonly basecolor: string;
    readonly normal: string;
    readonly roughness: string;
    readonly ao: string;
  };
  /** Metres covered by one repeat of the scan. */
  readonly tileMetres: number;
  /** Multiplies the scan's colour. */
  readonly tint: number;
  readonly normalScale: number;
  readonly aoIntensity: number;
}

/**
 * Which size of the scan maps to load. 1k (resized from the 2K Megascans with Lanczos, JPEG 90,
 * normals 95 without chroma subsampling) is 7.5 MB for all four scans, against 66.5 MB at 2k.
 * Only the 1k maps are kept.
 */
export const SCAN_RESOLUTION: '1k' | '2k' = '1k';

const SCAN_MAPS = {
  basecolor: `basecolor_${SCAN_RESOLUTION}.jpg`,
  normal: `normal_${SCAN_RESOLUTION}.jpg`,
  roughness: `roughness_${SCAN_RESOLUTION}.jpg`,
  ao: `ao_${SCAN_RESOLUTION}.jpg`,
} as const;

/**
 * Floor scan (arena layout): Quixel Megascans Temple Stone Tiles, 2K, a 2 x 2 m patch repeated
 * across the floor. Without the maps the floor stays plain. Values from the debug panel.
 */
export const FLOOR_TEXTURE: SurfaceScan = {
  dir: '/textures/temple_stone_tiles/',
  maps: SCAN_MAPS,
  tileMetres: 2,
  tint: 0xeaeaff,
  normalScale: 3,
  aoIntensity: 2,
};

/** Wall scan: Quixel Megascans Ancient Temple Wall (tiwmdezg), 2 x 2 m, repeated over all four walls. */
export const WALL_TEXTURE: SurfaceScan = {
  dir: '/textures/ancient_temple_wall/',
  maps: SCAN_MAPS,
  tileMetres: 2,
  tint: 0xeaeaff,
  normalScale: 3,
  aoIntensity: 2,
};

/**
 * Wall accents: Quixel Megascans Ancient Temple Wall (tirmdejdy, the pillar panel), one 2 x 2 m
 * panel every `spacing` metres along each wall, centred `height` metres up, `inset` off the wall.
 */
export const WALL_ACCENT = {
  scan: {
    dir: '/textures/ancient_temple_wall_accent/',
    maps: SCAN_MAPS,
    tileMetres: 2,
    tint: 0xeaeaff,
    normalScale: 3,
    aoIntensity: 2,
  } as SurfaceScan,
  size: 2,
  spacing: 10,
  height: 5,
  inset: 0.03,
} as const;

/** Variety on a scanned surface (src/fx/surface-variety.ts), so its 2 m repeat stops showing. */
export interface SurfaceVariety {
  /** Offset tiling: regions of the surface read the scan from different offsets. */
  readonly tiling: boolean;
  /** Noise frequency per scan tile for the regions; lower is bigger regions. */
  readonly tileCells: number;
  /** Offset steps per tile on each axis: 0 is free, 7 keeps the floor's 7 brick courses lined up. */
  readonly tileSnap: readonly [number, number];
  /** Which axes may shift: the walls shift sideways only, so their courses stay level. */
  readonly tileAxis: readonly [number, number];
  /** Half width of the blend between regions, 0 to 0.5: narrower ghosts less, wider hides seams. */
  readonly tileBlend: number;
  /** Large-scale colour and roughness variation: its size in metres (not a multiple of 2) and strength. */
  readonly macroScale: number;
  readonly macroStrength: number;
  /** Moss and weathering: wall moss rises from the base, floor moss creeps in from the walls. */
  readonly moss: 'wall' | 'floor' | 'none';
  /** Wall: how high the moss climbs, metres. Floor: how far it reaches in from the walls, metres. */
  readonly mossReach: number;
  /** Wall: scattered moss patches higher up, 0 to 1. */
  readonly mossPatches: number;
  /** Wall: dark water streaks running down from the top, 0 to 1. */
  readonly streaks: number;
  /** Dark grime where wall meets floor, 0 to 1. */
  readonly grime: number;
}

export const FLOOR_VARIETY: SurfaceVariety = {
  tiling: true,
  tileCells: 0.45,
  tileSnap: [0, 7],
  tileAxis: [1, 1],
  tileBlend: 0.12,
  macroScale: 7.3,
  macroStrength: 0.35,
  moss: 'floor',
  mossReach: 1.6,
  mossPatches: 0,
  streaks: 0,
  grime: 0.4,
};

export const WALL_VARIETY: SurfaceVariety = {
  tiling: true,
  tileCells: 1.25,
  tileSnap: [0, 0],
  tileAxis: [1, 0],
  tileBlend: 0.48,
  macroScale: 1.5,
  macroStrength: 1,
  moss: 'wall',
  mossReach: 8,
  mossPatches: 0.6,
  streaks: 0.6,
  grime: 1,
};

/**
 * The moss layer: Quixel Megascans Forest Nordic Rock Mossy Rough 05 (xiembdz), a 0.25 m scan
 * shown at `tileMetres` per repeat and offset-tiled too. `tint` multiplies its colour.
 */
export const MOSS_LAYER = {
  dir: '/textures/forest_moss_rock/',
  maps: SCAN_MAPS,
  tileMetres: 2.6,
  tint: 0xc8d8b8,
} as const;

/** Fog over the arena, dialled in with the debug panel (2026-12-14). */
export const FOG = {
  colour: 0x060608,
  density: 0.03,
} as const;

export const LIGHTS = {
  ambient: { colour: 0x1a1a22, intensity: 0.6 },
  /** Key light offset from Bodhi's centre, and the shadow box half size around it, in metres. */
  key: { colour: 0xffb36b, intensity: 0.7, position: [7.5, 20, 15] as const, shadowExtent: 9 },
  rim: { colour: 0xc23a16, intensity: 0.2, position: [-3, 2, -3] as const },
} as const;

export const POST = {
  /** Whole-frame brightness, 1 as rendered (debug panel, 2026-12-14). */
  exposure: 0.7,
  bloomIntensity: 0.9,
  bloomThreshold: 0.6,
  bloomSmoothing: 0.2,
  vignetteDarkness: 0.55,
  vignetteOffset: 0.35,
} as const;

/**
 * Shadow-map size per tier, as a power of two. 1024 over the 18 m shadow box is about 18 mm per
 * texel; 2048 looked the same at 1080p and cost several times as much to redraw in software.
 */
export const SHADOW_SIZE: Readonly<Record<QualityTier, number>> = {
  low: 512,
  medium: 1024,
  high: 1024,
};

export const CAMERA = {
  fov: 35,
  start: [0, 0.6, 5.2] as const,
  debugTarget: [0, 0, 0] as const,
  debugMinDistance: 1.5,
  debugMaxDistance: 12,
} as const;

/** Over-the-shoulder camera (M4.2). Metres and degrees. Tune by playtest. */
export const OTS_CAMERA = {
  /** Follow: behind and above the player, offset to the right shoulder. */
  follow: { back: 3.2, height: 1.6, shoulder: 0.6, lookHeight: 1.3, fov: 35 },
  /** Aim: closer, narrower, shifted further over the right shoulder. */
  aim: { back: 1.6, height: 1.5, shoulder: 0.8, lookHeight: 1.3, fov: 24 },
  /** Kept this far off the walls; it rises by this share of how far they push it in. */
  wallGap: 0.3,
  wallRise: 0.15,
  /** How far ahead of the player the camera looks when no aim point is set. */
  lookAhead: 4,
  /** Occluder dither: angular radius of the sight-line band, in radians. On only in aim, switched instantly. */
  occluderRadius: 0.6,
  /** Share of body pixels cut away at the centre of the band. Below 1 keeps the figure readable. */
  occluderMaxFade: 0.8,
  /** Critically damped smoothing times, in seconds. */
  positionSmoothTime: 0.25,
  lookSmoothTime: 0.15,
  fovSmoothTime: 0.2,
} as const;

/**
 * The camera at the end of a game (src/camera/ending-camera.ts): it pulls back from Branch, with
 * Bodhi's seat behind him. Distances in metres, `tilt` and `fov` in degrees; see EndingShot.
 */
export const ENDING_CAMERA = {
  lost: {
    back: 6,
    tilt: 34,
    fov: 42,
    focus: 0.3,
    low: 0.5,
    aside: 0.25,
    widest: 80,
    swing: 15,
    seconds: 3.2,
  },
  won: {
    back: 8,
    tilt: 28,
    fov: 45,
    focus: 0.9,
    low: 0.6,
    aside: 0.6,
    widest: 50,
    swing: 90,
    seconds: 5,
  },
  /** Then it drifts this far to either side, there and back in this long. */
  driftDeg: 7,
  driftSeconds: 40,
  /** Where it ends up is this far off the walls, and out of the gate on the front wall. */
  wallGap: 1.5,
  /** And no closer to Branch than this, whatever the angle. */
  nearest: 3.6,
  /** On the way there it may pass this close to them. */
  passGap: 0.3,
  /** With less room than this to swing round Branch, it cuts to `cutTo` of the way out instead. */
  swingRoom: 1.8,
  cutTo: 0.55,
  gate: { halfWidth: 7, depth: 2.4 },
  /** A pawn in the way of the view: how wide and how high it is. */
  pawnRadius: 1.1,
  pawnHeight: 2.8,
  /** Branch falls backward: how far behind his feet he comes to lie. */
  fallen: 0.9,
} as const;

/**
 * Room Branch takes at the end, as points about his feet (`x` to his left, `z` ahead of him): the
 * bow, the arms, and all of him as he lies. Near a wall he turns until they fit, in `seconds`.
 */
export const ENDING_STANCE = {
  lost: {
    points: [
      { x: 0, z: -2 },
      { x: 0.8, z: -1.2 },
      { x: -0.7, z: -1.2 },
      { x: 1.25, z: -1.9 },
      { x: -0.25, z: -2.3 },
    ],
    seconds: 1.3,
  },
  won: {
    points: [
      { x: 0.95, z: 0.4 },
      { x: -0.6, z: 0.3 },
      { x: 0.7, z: 0.8 },
      { x: 0, z: 0.95 },
      { x: -0.3, z: -0.4 },
    ],
    seconds: 0.6,
  },
  /** Kept off the walls. */
  gap: 0.05,
} as const;

/** Menu camera (M4.2, `menu_fullbody`): a fixed full-figure framing for the floating menu. */
export const MENU_CAMERA = {
  position: { x: 0, y: 4.2, z: 3 },
  lookAt: { x: 0, y: 5, z: -20 },
  fov: 35,
  smoothTime: 0.3,
} as const;

/**
 * The entrance (arena layout): a gate model on the front wall, opposite Bodhi, facing into the
 * room, standing on the floor. `embed` is how much of its depth sinks into the wall (0 none,
 * 1 all). `yaw` turns the model so its front faces the room: Math.PI if its front is +Z.
 */
export const ENTRANCE = {
  url: '/models/entrance.glb',
  height: 10,
  x: 0,
  embed: 0.5,
  yaw: Math.PI,
  /** The rock in the middle of it, which the player walks round: this far either side, from z. */
  rock: { halfWidth: 2, z: 22.7 },
} as const;

/**
 * The dragon bells (arena layout): two large bells hanging by a short chain from the top of the
 * walls, in the middle of the room, which swing when an arrow hits them.
 * `height` is the bell's own height in metres, `bottom` its lowest point above the floor; the
 * chain makes up the rest of the way to the top of the walls.
 */
export const BELLS = {
  url: '/models/dragon_bell.glb',
  height: 6,
  bottom: 9,
  /** Bell centres on the floor plan. Wide enough apart that neither swing reaches the other. */
  positions: [
    { x: -6, z: 0 },
    { x: 6, z: 0 },
  ],
  /** Turns each bell about its own vertical axis, in radians (the model's front is not known). */
  yaw: [0, 0],
  chainRadius: 0.06,
  /** Share of the bell's width used as the hit cylinder (the bell flares at the lip). */
  hitRadius: 0.8,
  /** Swing: damping (1/s; higher dies faster), the largest tilt (rad), and the angular speed an
   * arrow adds per metre of lever (rad/s per m). At 6 m of lever a hit gives about 0.33 rad/s,
   * a swing of roughly 15 degrees that fades over ten seconds or so. `pushSeconds` is how long
   * the bell takes to pick up the arrow's push (its weight): shorter is snappier. */
  swing: { damping: 0.5, maxAngle: 0.4, hitGain: 0.055, pushSeconds: 0.12 },
  /** How long the ring (for the sound, later) lasts, in seconds. */
  ringSeconds: 3,
  /** The bell can stun again once its swing is smaller than this (radians): the cooldown. */
  settledAngle: 0.03,
} as const;

/**
 * A rung bell stops Bodhi, his arms and the marching pawns for a moment (BellStun), shuddering.
 * They stop over `stopSeconds` and are back at full speed `holdSeconds` + `wakeSeconds` after the
 * ring.
 */
export const BELL_STUN = {
  holdSeconds: 3,
  stopSeconds: 0.12,
  wakeSeconds: 0.5,
  /** The shudder: hard at the strike, fading over about `strikeFade` seconds to `tremble` (0 to 1). */
  strikeFade: 0.45,
  tremble: 0.25,
  /** Largest shake: degrees per arm bone, finger bone, head, and the pawns' turn and lean. */
  armDeg: 1.1,
  fingerDeg: 4,
  headDeg: 5,
  pawnYawDeg: 5,
  pawnRollDeg: 3,
  /** How far the whole figure shakes, in metres. */
  bodyMetres: 0.14,
  /** How far Bodhi's eyes stay open while stunned (1 fully). */
  eyesOpen: 0.45,
} as const;

/**
 * The metal backdrop on the back wall, behind Bodhi: a corona around his arms, seen from the
 * entrance. `height` is its whole size in metres (its own proportions are 0.8 wide to 1 tall),
 * pegs included. `bottom` is the lower edge of its main flat section above the floor; the narrow
 * pegs under that section (`pegs`: the share of the height they take, 0.2064 of 1.9025 in the
 * model) sink under the floor when it is 0. `yaw` turns it (0 faces the room if its front is +Z).
 * `fog`: whether the room's fog dims it; off keeps it bright at the far end.
 */
export const BACKDROP = {
  url: '/models/metal_backdrop.glb',
  /** Sized so the arch's inner edge (`rim`) is at Bodhi's top hand tip: height * (rim - pegs) = 10 m. */
  height: 13.7,
  bottom: 0,
  pegs: 0.1085,
  /** Where the inside of the round arch is at the top of the model, as a share of its height (measured). */
  rim: 0.84,
  x: 0,
  embed: 0,
  yaw: 0,
  fog: false,
} as const;

/** Bodhi (§1.1): the top arm reaches this many metres above the floor, at the far end of the arena. */
export const BODHI = {
  topArmHeight: 10,
  position: { x: 0, z: -20 },
} as const;

/** The Branch player stands this tall, in metres (feet on the floor). */
export const BRANCH = { height: 1.9 } as const;

/** Arena (§4.8). Metres. Bodhi sits at the origin; the player starts on the near side and faces it. */
export const ARENA = {
  /** Half the square's side: 25 m, so the arena is 50 m per side. */
  halfWidth: 25,
  /** Keeps the player and pawns clear of the arena edge. */
  margin: 0.6,
  playerStart: { x: 0, z: 20 },
  /** Yaw of pi faces -z, towards Bodhi. */
  playerYaw: Math.PI,
} as const;

/** Player movement tunables (§4.8, §4.7). */
export const PLAYER_MOVE = {
  /**
   * Ground speed per locomotion clip, in m/s. Measured from each clip's planted foot at Branch's
   * 1.9 m height, so the feet do not slide. Back runs are naturally slower than forward and strafe.
   */
  clipSpeed: {
    run_fwd: 4.0,
    run_back: 3.0,
    strafe_left: 4.1,
    strafe_right: 4.1,
    aim_walk_fwd: 1.07,
    aim_walk_back: 0.88,
    aim_walk_left: 1.41,
    aim_walk_right: 1.42,
  } as Record<string, number>,
  /** Yaw in radians per pixel of mouse or touch look. */
  lookSensitivity: 0.0025,
  /** Pitch in radians per pixel of mouse or touch look. Mouse up looks up. */
  pitchSensitivity: 0.0025,
  /** Pitch limits in radians: down is negative. */
  pitchMin: -0.5,
  pitchMax: 0.7,
} as const;

/** Free cam (§4.6, Camera option). Flies and is limited to the room, not the arena. */
export const FREE_CAM = {
  speed: 4,
  lookSensitivity: 0.004,
  /** Half sizes of the flying volume, in metres. */
  bounds: { x: 24.5, y: 17, z: 24.5 },
  minY: 0.2,
} as const;

/** Body shading (M2.4): a desaturated base, a faint red rim from behind, and a slow breathing sway. */
export const BODY_SHADING = {
  /** 1 keeps the baked colour; 0 is greyscale. */
  saturation: 0.35,
  rimColour: 0x6b0f14,
  rimStrength: 0.6,
  rimPower: 3.0,
  /** Sway amplitude in figure units, and its angular rate in radians per second. */
  breathAmount: 0.012,
  breathRate: 0.9,
} as const;

/** Steam (M2.5). It streamed off Bodhi's arms once; Branch's green steam starts from these numbers. */
export const ARM_SMOKE = {
  /** 0 to 1. Scales the launch rate, so the steam thickens as it rises. */
  amount: 1,
  /** Particles per second at amount 1. */
  ratePerAmount: 240,
  maxParticles: 1000,
  lifeMin: 2.8,
  lifeMax: 4.8,
  /** Starting and final particle size in world units. */
  size: 0.05,
  endSize: 0.24,
  /** Launch speed along the surface normal, in world units per second. */
  speed: 0.04,
  /** Upward pull, per second squared. */
  buoyancy: 0.09,
  /** Strength and scale of the shared flow field that bends particles into streams. */
  flow: 0.12,
  flowScale: 3.0,
  colour: 0xc0281e,
  /** Above 1 so the bloom picks the steam up. */
  intensity: 0.15,
  /** Peak opacity of one particle; many overlap. */
  opacity: 0.25,
} as const;

/**
 * Bodhi's revival in Endless (src/fx/revival.ts, src/fx/vortex.ts): he comes apart, then an orb of wet
 * paint winds up out of the nexus on his back until it hides him, then it bursts, floods the room
 * and dries away, while his arms grow out of the nexus. Tuned in revival-clips.html.
 */
export const REVIVAL = {
  /** Seconds: he comes apart, nothing is left of him, the orb grows, strains, bursts, and dries. */
  fall: 1.4,
  pause: 3,
  gather: 3.7,
  swell: 0.8,
  burst: 0.5,
  flood: 3.6,
  /** Seconds an arm takes to grow out, and between one arm and the next. */
  armSeconds: 1.6,
  armStagger: 0.12,
  /** When the arms start, in lengths of the swell from its beginning (1 at the burst). */
  armStart: 1.6,
  /** The orb: radius in metres once grown, and the height of its middle over the floor. */
  size: 4.2,
  height: 2.9,
  /** How hard it throbs, and how much it swells before the burst (shares of its radius). */
  pulse: 0.04,
  strain: 0.12,
} as const;

/**
 * Pawns without Bodhi: while he is gone they stand still, their eyes shrink away and they dim to
 * `dim` of their light. `offSeconds` and `onSeconds` are how long they take to lose and regain it.
 */
export const PAWN_POWER = { dim: 0.3, offSeconds: 0.9, onSeconds: 1.4 } as const;

/** The orb's paint and its motion (src/fx/vortex.ts). */
export const VORTEX = {
  /** Vortices in motion: each spins a painted shell, and a ring in the same plane, about its axis. */
  drivers: 9,
  /** Turns a second when it starts, and how many times faster it is by the burst. */
  spin: 0.16,
  windUp: 10,
  /** How differently the vortices turn (0 all alike), and the share of them that turn the other way. */
  variety: 1,
  counter: 0.8,
  /** How far apart their axes lean (0 one plane, 1 every way), and how fast the axes wander. */
  tilt: 1,
  wander: 1,
  /** How deep the shells are stacked, and how wide a band each one paints around its middle. */
  depth: 0.58,
  band: 0.65,
  /** How much the streaks slant into spirals, and how finely they are divided. */
  twist: 1.05,
  streaks: 1,
  /** The rings: how far they reach (in orb radii, 1 none) and how tightly they are wound. */
  rings: 2,
  winding: 0.45,
  /** The paint, as in the watercolour behind the arms. */
  coverage: 0.56,
  opacity: 0.8,
  glow: 0.4,
  lines: 0,
  grain: 0.4,
  fray: 0.6,
  /** How solid the middle is: under 1, he can be seen through it. */
  core: 1,
  /** The burst: how far the shells fly (in orb radii), and how bright it flashes. */
  fling: 6,
  flash: 1.2,
  /** The flood over the floor and walls: how far (metres), how solid, how ragged its border. */
  floodReach: 26,
  floodOpacity: 0.75,
  lobes: 0.55,
  /** How paint goes: 0 fades evenly, 1 breaks up into patches. */
  dissolve: 0.8,
  paleColour: 0x9c2c28,
  lineColour: 0xcc4236,
} as const;

/**
 * Spectral trail: wet red watercolour that bleeds off Bodhi's arms, behind them
 * (src/fx/spectral-trail.ts).
 */
export const SPECTRAL_TRAIL = {
  /** 0 turns it off. */
  strength: 1,
  /** How fast everything below runs: the same shapes, sooner made and sooner gone. */
  speed: 0.55,
  /** Seconds paint stays wet. */
  life: 1.15,
  /** Metres per second: how fast wet paint creeps outward, and drifts up. */
  spread: 2.2,
  rise: 0,
  /**
   * How much of the arm's speed its paint keeps (0 to 1), and how soon that is spent (a second loses
   * about this many times over).
   */
  momentum: 0.8,
  drag: 3,
  /** How much wider the brush opens in a swing, and the speed (metres per second) that opens it all. */
  swing: 2.55,
  swingSpeed: 14,
  /** How old paint goes: 0 fades evenly, 1 breaks up into patches where it lies. */
  dissolve: 0.38,
  /** Broken edges: 0 is smooth round lobes, 1 frays into thin fingers. */
  detail: 0,
  /** Paint a still arm gives (0 to 1), and the speed (metres per second) that gives all of it. */
  stillInk: 0.5,
  fullSpeed: 2.5,
  /** Width of the brush, as a share of the arm's and the palm's own radius. */
  armWidth: 0.4,
  palmWidth: 0.1,
  /** Metres past the palm that the brush reaches. */
  fingerReach: 0.8,
  /** The glaze, and the fine lines at its border. */
  paleColour: 0xa83a34,
  lineColour: 0xc84a40,
  /** How much the paint covers, how strong its border lines are, and how much paper shows (0 to 1). */
  opacity: 0.48,
  lines: 0.38,
  grain: 0.66,
  /** How much the paint shows on black. Low, so it stains the scene and does not light it. */
  glow: 0.05,
  /** Size of its own passes, as a share of the render resolution. */
  resolution: 0.9,
  /** Softness of the borders, as a share of the screen's height seen from `lineDistance` metres. */
  lineStep: 0.0016,
  lineDistance: 23,
} as const;

/** Ground fog (M2.5): a raymarched layer that hugs the floor and drifts. */
export const GROUND_FOG = {
  density: 0.3,
  /** Height above the floor where the fog thins to nothing. */
  height: 0.5,
  colour: 0x55536a,
  /** Noise frequency per world unit, and drift speed. */
  scale: 1.6,
  speed: 0.06,
  /** Resolution of the fog pass, as a share of the render resolution (it is scaled up by depth). */
  resolution: 0.5,
} as const;

/**
 * Wall mist and top fade (arena layout), in the ground fog pass: drifting mist in the fog colour
 * on the walls, thickest low down, and the upper walls fading into the room's darkness, so the
 * room's edges and the top edge of the walls do not draw the eye.
 */
export const WALL_MIST = {
  /** Peak mist on the walls, 0 to 1. */
  amount: 0.1,
  /** How far out from a wall the mist reaches, metres. */
  reach: 10,
  /** Height where the mist has thinned out, metres. */
  height: 7,
  /** Height where the walls start fading to darkness, and where they are fully dark, metres. */
  fadeStart: 0,
  fadeEnd: 17,
  /** Noise size per metre for the mist's drift. */
  scale: 0.3,
} as const;

/**
 * Bodhi's gaze: the eyes follow the player. The head turns toward the player, limited so it
 * never looks behind itself (`yawLimitDeg` of neck twist each way); what the head cannot cover,
 * the face eye makes up by sliding inside the hood, like an iris in its socket. The hand eyes stay
 * put and only their pupils move. Angles in degrees, rates per second (exponential approach).
 */
export const GAZE = {
  on: true,
  yawLimitDeg: 75,
  pitchUpDeg: 28,
  pitchDownDeg: 18,
  /** How quickly the head follows; the eyes are quicker, so they lead it. */
  headRate: 2.6,
  eyeRate: 11,
  /** The gap between where the head points and the player, at which the eye reaches the edge of its socket. */
  eyeRangeDeg: 35,
  /**
   * The face eye's travel inside the hood, in figure units (the eye itself is about 0.037 wide).
   * The hood is a bowl behind the eye: the cloth falls away below it but rises to the brow above
   * and to the sides, so a flat eye slid there passes through the cloth and shows in pieces. Measured
   * from the mesh: the eye rests `socketDrop` below its modelled spot (where there is room across),
   * then may move `socketAcross` either way, `socketUp` up and `socketDown` down, as an ellipse.
   */
  socketDrop: 0.01,
  socketAcross: 0.025,
  socketUp: 0.008,
  socketDown: 0.03,
  /** How far a hand eye's pupil moves, as a share of the eye's radius. */
  pupilShift: 0.5,
  /**
   * The neck, in the body mesh's own coordinates (the mesh spans -1 to 1): the twist grows from
   * nothing at `neckLow` to the full turn at `neckHigh`, and the head turns about the vertical
   * line through `pivot` (the nod about the horizontal one at its height). The hood starts to
   * push out of the chest at about 0.30 and the shoulders end there, so the twist starts there:
   * lower and the shoulder cloth twists with the head.
   */
  neckLow: 0.3,
  neckHigh: 0.4,
  pivot: { x: 0, y: 0.3, z: -0.14 },
} as const;

/** Hood void (M2.5): an elliptical dark region behind the face eye, sized in world units. */
export const HOOD_VOID = {
  width: 0.1,
  height: 0.085,
  depth: 0.08,
  /** Moves the void up (positive) or down along the hood. */
  lift: -0.05,
} as const;

/**
 * Pawn march (M6.2). Placeholder tunables. The walk is a heavy barrel's: tip onto a base edge, turn
 * about it so the far side swings forward, set down, repeat on the other edge. Each step moves the
 * centre 2 * pivotOffset * sin(pivotDeg / 2), about 0.44 m, so 0.8 s steps are about 0.56 m/s, half
 * the player's walk (1.07 m/s). Pawn height is 2.75 m, set by the user (the plan's "player height"
 * note is superseded).
 */
export const PAWN_MARCH = {
  /** Seconds per step (one tip, turn and set-down). */
  stepSeconds: 0.8,
  /** Walk: lean onto the grounded edge, degrees. */
  rollDeg: 9,
  /** Walk: turn about the grounded edge per step, degrees. Sets the stride. */
  pivotDeg: 40,
  /** Half the base width (metres): the distance from the base centre to the edge it pivots on. */
  pivotOffset: 0.65,
  /**
   * Collision radius (metres) of a standing pawn's base: the widest measured base of the three
   * designs (0.65, 0.70, 0.68 m), so pawns don't overlap. Two pawns push apart inside twice this.
   */
  bodyRadius: 0.7,
  /** Stagger: backward lean in degrees, and the pause before marching again. */
  staggerTiltDeg: -12,
  staggerSeconds: 0.6,
  /** Death: crack shake, backward fall, then fade. */
  deathCrackSeconds: 0.25,
  deathFallSeconds: 0.8,
  deathFadeSeconds: 0.5,
  /** Spawn: rises from this depth below the floor over the rise time. */
  spawnDepth: 2.75,
  spawnRiseSeconds: 0.6,
  /** A pawn that loses its power mid-step falls flat again in this long. */
  dropSeconds: 0.3,
  /** Within this many metres of the player, a pawn has reached them (game over in play). */
  reachRadius: 0.9,
  /** Pawns active at once (plan: maxActivePawns). */
  maxActive: 12,
} as const;

/**
 * A slam raises a pawn where its hand landed. The pawn starts to rise once the hand has lifted
 * `liftOff` metres above where it rested on the floor, and while the hand is still low the pawn's
 * top stays `handMargin` metres under the hand's lowest skin, so it follows the hand up instead of
 * passing through it.
 */
export const SLAM_SPAWN = {
  liftOff: 0.15,
  handMargin: 0.1,
} as const;

/**
 * Pawn eye (M6.1). One size for every design: a glowing orb (full sphere) of this radius in metres,
 * with Bodhi's eye shader on its front half. 0.15 m mostly fills pawn 1's hollow. Positions (set by hand in
 * assets/work/pawns/orb/pawn_N_orb.blend) are
 * in the pawn's own space (metres, floor at y 0, front at +z). Design 1: in the hollow under its curled
 * hand. Design 2: floating just above the gap between the palms. Design 3: in the gap between the
 * fingers. Index = design - 1.
 */
export const PAWN_EYE_SIZE = { radius: 0.15 } as const;

/**
 * Bodhi as an arrow target (§4.4): each palm eye takes `handHp` hits, then its arm dissolves; the
 * face eye takes `bodhiHp` hits, then all of Bodhi dissolves. Eyes are hit as spheres as wide as
 * the eye disc, plus `eyeMargin` metres; a reticle passing within `aimNear` metres of an eye aims at
 * its depth. Every eye is vulnerable for now; the stage director (M7.2) will gate them.
 */
export const PLAYER_HIT = {
  /** Branch's radius for a slamming or swiping hand, in metres. */
  radius: 0.3,
  /** A slammed hand is deadly until this long after it lands, in seconds; then it only rests. */
  slamAfter: 0.1,
} as const;

/** How the fight runs (M7.2, director.ts). Times are Bodhi's own: a bell's stun stops them too. */
export const ENCOUNTER = {
  /** Pawns to destroy for each palm eye to open, and how long it and the face stay open (seconds). */
  pawnsPerEye: 3,
  eyeSeconds: 8,
  faceSeconds: 8,
  /** Before the first move, and from an arm coming to rest to the next move (seconds). */
  firstMoveSeconds: 3,
  restSeconds: 5,
  /** Bodhi's moves, in turn, over and over. */
  order: ['slam', 'throw', 'slam', 'throw', 'slam', 'laser'],
  /** Pawns each slam raises, by stage (one more for each hit on Bodhi's face; the last stays). */
  pawnsPerSlam: [1, 1, 2, 2, 3],
  /** Between pawns raised together, in metres: clear of each other (PAWN_MARCH.bodyRadius). */
  pawnSpacing: 1.7,
  /** Metres from Bodhi's centre within which he swipes at Branch, and seconds between swipes. */
  swipeRange: 7,
  swipeCooldown: 8,
  /** A destroyed arm grows back after this long, in seconds. */
  regrowSeconds: 90,
  /** How strongly the eye that can be hurt pulses (1 normal). */
  openPulse: 4,
} as const;

/**
 * Endless gets harder each time Bodhi is brought back: these ENCOUNTER times shorten by `step` a
 * revival, down to `least` (seconds). All are there by the fifth.
 */
export const ESCALATION = {
  restSeconds: { step: 0.5, least: 2.5 },
  eyeSeconds: { step: 0.75, least: 5 },
  faceSeconds: { step: 0.75, least: 5 },
  regrowSeconds: { step: 10, least: 45 },
} as const;

/**
 * The hand that covers Bodhi's face while it is protected (FaceGuard). It rises when the reticle of a
 * drawn arrow passes within `aimNear` metres of the face eye, and stays while it is within `aimKeep`
 * and for `lingerSeconds` more: an arrow takes up to a second to arrive. Branch counts as in front
 * within `middle` metres of the centre line. `shield` (metres) widens the raised hand, to close the
 * gaps between its fingers, and `flinchSeconds` is how fast its shake at an arrow dies away.
 */
export const FACE_GUARD = {
  aimNear: 1.4,
  aimKeep: 2.2,
  lingerSeconds: 1.1,
  middle: 4,
  shield: 0.15,
  flinchSeconds: 0.18,
} as const;

/**
 * Seconds from the end of a game to its message: Branch falls, or Bodhi dissolves, and the camera has
 * pulled back. Fire brings it up at once, after `skipFrom`.
 */
export const END_DELAY = { lost: 3.4, won: 5, skipFrom: 0.8 } as const;

/** Game Over drains the picture: how much of its colour goes, its grain, and how fast (seconds). */
export const END_GRADE = { drain: 0.75, grain: 0.035, seconds: 2.5 } as const;

export const BODHI_COMBAT = {
  handHp: 3,
  bodhiHp: 5,
  eyeMargin: 0.05,
  aimNear: 1.5,
  dissolveSeconds: 1.6,
} as const;

/**
 * Arrows against pawns: only the eye orb is a target. `eyeMargin` (metres) is added to the orb's
 * radius, for the arrow's own thickness and a little aim forgiveness. For aiming only (the reticle's
 * aim point), the body is a column `bodyRadius` wide from the floor to `bodyBelowEye` under the orb,
 * and a reticle passing within `aimNear` metres of an eye aims at that eye's depth.
 */
export const PAWN_HIT = {
  eyeMargin: 0.05,
  bodyRadius: 0.55,
  bodyBelowEye: 0.25,
  aimNear: 1,
} as const;

export const PAWN_EYE = [
  { x: 0.063, y: 2.303, z: 0.002 },
  { x: -0.022, y: 2.545, z: -0.001 },
  { x: 0.0, y: 2.36, z: -0.005 },
] as const;
