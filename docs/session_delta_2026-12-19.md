# Session delta: M3.2 arm attacks (2026-12-18 to 2026-12-19)

Milestone: M3.2 (arm animation), with runtime work that M3.3 builds on. The step-by-step detail is in
`implementation_plan.md`, progress-log rows 336 to 350. This file sums up the session: what changed,
why, the traps found on the way, and what is still open.

## Outcome

| Arm(s) | Attack | Status |
|---|---|---|
| all five | slam | reworked: authored hand poses, flat palm landing, fluid timing, small bounce |
| 4, 0 (outer) | swipe | new: whip-like sweep along the user's overhead path |
| 2 (centre) | laser | new: arch over the head, pulsing charge, recoil, 3 s tracking beam |
| 1, 3 | grab and throw | new: draw from the back at the nexus, overhand throw at the player, sludge that slows |
| all | idle | touch stutter between neighbouring hands fixed |

The rules held throughout. No two hands or arms touch: the closest gap seen in game is 1.5 cm, and
the guard never had to step in for the final throw clips. Neighbouring arms are never active at once.
Arms show only past the nexus, and clip ends meet the idle without a seam.

## Changes, in order

### 1. Idle touch stutter (arms 4 and 0)
- **Symptom:** finger capsules touched, then the hands stuttered and jerked away.
- **Fix:** the live guard now leans the livelier arm away, turning the whole arm about its sway root,
  instead of easing its sway. Added a pin after a hard save, midpoint checks in the planner and a
  keep-ahead crossfade.
- **Result:** in an 8-minute idle run, emergencies fell from 30 to 2, with red 0.

### 2. Authored hand poses
- **New file `assets/work/anim/long/hand_poses.blend`.** The user poses the hands here and the tools
  read the poses from it. The frames are:

  | Frame | Pose | Arms |
  |---|---|---|
  | 10 | fist | all |
  | 20 | open palm | all |
  | 30 | point | arm 2 |
  | 40 | grip | arms 1 and 3 (generated) |

- `tools/blender/copy_hand_pose.py` copies arm 0's template to the other hands, matching fingers by
  anatomy and mirroring for the right hands (arms 4 and 1).
- `tools/blender/export_hand_poses.py` writes `hand_poses.json`, which the attack scripts read with
  `--hand-poses`.

### 3. Slam (`slam_snake.py`)
- The palm lands flat: it tilts until the palm and finger-base skin are level, then sets down until
  the deformed skin touches the ground. The gap at the knuckle end is 0.2 to 0.6 cm (was 1 to 4 cm).
- The hand follows a C1 Hermite curve in time. It drops the last two frames at an even 5.3 m/s.
- One rebound of 1 to 2 cm (was about 6 cm), with no second touchdown.

### 4. Swipe (`swipe_snake.py`, arms 4 and 0, 106 frames)
- **Path:** follows the green path from the user's overhead sketch: swing back, then a low whip sweep
  that ends in front of the body.
- **Back bend:** removed the sharp back bend (73 to 90 degrees). The forearm now turns at most 28
  degrees off the arm's line.
- **Fluid motion:**
  - Hermite timing, so there is no stop-and-go at the keys.
  - The arm trails a lagged copy of the hand, like a rope.
  - A slow wave travels down the arm.
  - The fingers unfurl one after another instead of snapping open as a separate step.
- **Withdraw:** the hand coasts to a single turnaround after the hit (frame 60), with no drift or surges.

### 5. Smoothness fixes for all attacks
- **Dense bake:** attacks are now keyed at 120 per second (`--bake-fps 120`). At 24 keys per second,
  the game's per-bone blending pulled the sliding chain off its curve, and hand speed jumped by up to
  282% from one frame to the next. Now the median change is 1.5 to 3.8%.
- **Retime:** `tools/blender/retime_gltf_clips.mjs` scales the dense clips' times by 24/120 after
  export. It clones accessors that clips share. Each clip records its `fps`.
- **Disconnected bones:** connected bones ignore pose translation, which left a wobble of about 5 mm.
  The scripts now set `use_connect = False` on the chain; the heads don't move.

### 6. Laser (`laser_snake.py`, arm 2)
- **Clips:**
  - `laser_rise` (30 frames): an arch over the head. The fingers close into the point during the
    arc, and the aim blends in over the last 0.55 s.
  - `laser_aim`: 91 held poses, 13 yaws from -90 to 90 degrees by 7 distances (5 to 45 m), blended
    bilinearly.
  - `laser_return` (36 frames).
- **Runtime:** `src/actors/bodhi-laser.ts` and `src/fx/laser-fx.ts`. The phases are:

  | Phase | Length | Behaviour |
  |---|---|---|
  | charge | 3 s | finger tracks the player; pulsing glow and sparks on the fingertip |
  | recoil | 1 s | aim held |
  | fire | 3 s | constant beam chasing the player at 3.1 m/s |

  The recoil lag lets a player who keeps running escape the beam.
- **Aim fixes:**
  - The aim was one pose off, fixed by reading pose i at (i+1)/fps.
  - The beam and aim now follow the finger's own line, from the index knuckle to the tip.

### 7. Grab and throw (`throw_snake.py`, arms 1 and 3)
Built first, then reworked twice after user review.
- **Clips:** three per arm, aimed -40, 0 and +40 degrees. They're baked at 120 fps and run 3.13 s.
  The grab is at frame 15 and the release at frame 44.
- **Draw from the back** (final version):
  - The hand rises palm-forward and tips back over its knuckles.
  - The arm makes a round hook over the shoulder; it was a tight hairpin that crumpled the mesh.
  - Out of sight behind the body, the hand turns over about its own fingers. The palm turns through
    the outward side so the thumb swings clear of the back.
  - The palm meets Bodhi's back at the nexus. The grab point is 0.22 depths behind it.
  - The hand pulls straight back out, and the fingers close only once it is in place.
- **Throw:**
  - The wrist lays back, with the palm up and the fingers back.
  - The arm comes over the top. At release the palm faces the target.
  - The wrist snaps through until the fingers point forward, then down. The fingers spring off the
    ball, then the arm follows through and recovers.
- **Lesson:** the hand's turn is built from explicit single-axis rotations, never shortest-path
  blends between far-apart keys. Those blends picked their own axis and read as a twist. The first
  version also showed the palm backward in the windup, so the hand righted itself only after release.
- **Runtime:** `src/actors/bodhi-throw.ts`.
  - `ThrowDriver` blends the yaw clips toward the player. The aim tracks until 0.25 s before release.
  - The ball forms in the palm. Flight time is 0.45 s plus 0.032 s per metre, clamped to 0.6 to 1.6 s.
  - The arc is lowered if it would rise above 8.3 m, which keeps it under the bells (bell bottom 9 m).
  - Helpers: `yawWeights` and `solveThrow`.
- **Sludge:** `src/fx/sludge-fx.ts`.
  - The splat spreads in 0.7 s, then creeps. It lingers 9 s, then sinks away over 1.5 s.
  - It slows the player to 45%, over the solid body of the splat only.
  - Droplets fly from the impact.
  - The ball, the sludge and the droplets use the arms' spectral material, sharing its rim and glow
    uniforms. The sludge is a raised surface about 7 cm thick, so its edges catch the rim.
- **Material helper:** `src/fx/spectral-arm.ts` has a new `createSpectralLike()`. It builds a
  material that shares a spectral arm's uniforms, so a rim or glow tweak on the arms reaches it too.

### 8. Export and runtime plumbing
- **`tools/blender/export_arm_clips.py`:**
  - `--extra-action` (repeatable), `--laser-report` and `--throw-report`.
  - Clips named `laser_*` or `throw_*` are marked as parts of one action.
  - The manifest gets `laser` and `throw` blocks.
- **`src/actors/bodhi-arm-rig.ts`:**
  - The `ActionDriver` interface, for composite actions.
  - The GLB URL is cache-busted by its manifest's hash.
  - Clip `fps` and `part` fields.
  - The nexus curve is read one frame earlier, to match glTF timing.
- **Dev viewer** (`src/debug/bodhi-clips.ts`, `bodhi-clips.html`):
  - One button per action per arm, slam first, so swipe, laser and throw share a column.
  - A stand-in player: WASD, a keep-running toggle, and near, mid and far placements.
  - Arena and figure views.
  - Fire-laser and throw (nearer arm) buttons.
  - Laser, throw and sludge stats.
  - `window.__bodhi` hooks for headless tests.
- **Lint:** `/* global process, console */` added to `retime_gltf_clips.mjs`.

## Traps worth remembering

- **glTF timing:** the exporter times Blender frame F at F/fps; it does not start at 0. Read clip
  pose i at (i+1)/fps.
- **Connected bones:** connected bones drop pose translation. Disconnect the chain before keying a
  snake solve.
- **Sparse keys:** 24 keys per second is too sparse for a chain that slides along its curve, because
  per-bone blending leaves the path. Bake at 120 and retime after export.
- **Hand pose generation:** set `rig.animation_data.action = None` first, or the action overrides
  the manual pose.
- **Hand turns:** build large hand turns from explicit axes. Shortest-path blends between keys more
  than about 90 degrees apart look like twists.
- **Material clones:** `Material.clone()` does not carry `onBeforeCompile`, so a cloned spectral
  material loses its rim. Use `createSpectralLike()`.
- **Non-indexed geometry:** `IcosahedronGeometry` is non-indexed, so call `mergeVertices` before
  `computeVertexNormals`, or the shading comes out faceted.
- **Mesh lookups:** when finding an arm's material by traversing its meshes, skip `eye_*` meshes.

## Pipeline (container side)

- **Build one arm:** `build_arm.sh K`. It exports through `runexp3.sh` with the swipe, laser or throw
  extras, retimes the dense clips (factor 24/120), optimises with `gltf-transform` meshopt, and copies
  the result to `public/models`.
- **Attack runners:**
  - `runswipe.sh K`
  - `runlaser.sh`
  - `runthrow.sh K YAW`
  - `runslam.sh K`
- **Throw tuning:** the constants read environment variables. Examples are `THROW_G`, `THROW_REACH`,
  `THROW_ROLL`, `THROW_LAY`, `THROW_LOOP_OUT` and `THROW_REL_IN_OUT`.
- **Headless checks:** Playwright and Chrome (swiftshader) run against vite on 127.0.0.1:5173.

## Files added or changed this session

- **Tools** (`tools/blender/`):
  - `slam_snake.py`, `swipe_snake.py`, `laser_snake.py`, `throw_snake.py`
  - `export_arm_clips.py`, `export_hand_poses.py`, `copy_hand_pose.py`
  - `retime_gltf_clips.mjs`
- **Source** (`src/`):
  - actors: `bodhi-arm-rig.ts`, `bodhi-arms.ts` (guard and lean), `bodhi-laser.ts`, `bodhi-throw.ts`
  - fx: `laser-fx.ts`, `sludge-fx.ts`, `spectral-arm.ts`
  - debug: `bodhi-clips.ts`
- **Page:** `bodhi-clips.html`
- **Tests** (`tests/`): `bodhi-laser.test.ts`, `bodhi-throw.test.ts`, `bodhi-arm-rig.test.ts` (the
  `slamNexusAt` expectation)
- **Models** (`public/models/`): `bodhi_arm_0..4_rig.glb` and `.json`
- **Animation work files** (`assets/work/anim/long/`):
  - `hand_poses.blend` and `hand_poses.json`
  - the slam, swipe, laser and throw blends (throw: `bodhi_arm_{1,3}_throw_y{-40,0,40}.blend`)
- **Reports** (`docs/progress/`): `M3.2_slam_*`, `M3.2_swipe_*`, `M3.2_laser_*` and `M3.2_throw_*`
  JSON files
- **Plan:** `implementation_plan.md`, progress-log rows 336 to 350

## Verification at the end of the session

- On the PC copy, prettier, tsc and eslint are clean. In the container, vitest passes 206 of 206.
- **Headless throw test:**
  - A standing player is hit at every distance from 12 to 40 m.
  - A running player dodges: misses of 0.6 to 1.9 units, landing on the floor.
  - No arm contact, no emergencies, no console errors beyond a 404 for an unrelated resource.
- Arms 1 and 3 never come within 4.7 cm of the body or another arm offline. In game the closest gap
  is 1.5 cm.

## Open items

- **Sludge rim:** from low camera angles the whole puddle catches the red rim and reads quite bright.
  The settings match the arms exactly; a sludge-only rim reduction is offered if wanted.
- **Throw follow-through:** arm 3's +40 degree throw passes within 4.7 to 5.2 cm of the body in its
  follow-through (frames 49 to 52). That is clear, but under the 6 cm build margin.
- **Not started:** integrating the arm attacks into the game itself (outside the dev viewer), M3.3 and
  M3.4.
