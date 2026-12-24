# Bodhi — Implementation Plan

> Paste this file as **Message 2** in a new session, followed by the latest Session Delta as **Message 3**.
> The **Active Checkpoint** line below is the only work in scope for a session.

**Active Checkpoint:** `BP0.6 — Branch Mixamo rig (re-rig after quiver cut)` (Branch player track; Bodhi M3.1 continues in its own chat)

---

## 1. Vision

A Three.js boss encounter shown from a third-person camera. A small archer in the foreground fights **Bodhi**, a huge seated hooded figure with five spectral arms. Bodhi conjures **spectral chess pawns** that tip-march toward the player. Destroy enough pawns and one hand becomes vulnerable. Destroy that hand and Bodhi's **face eye** glowers in anger, opening a brief window for one hit. Five such stages kill Bodhi.

Mood: a dark, gloomy room lit by faint diffuse light from above. Almost all the light comes from glowing surfaces: Bodhi's eyes and arms (red/orange) and the player's antlers, bow, arrows and the menu (**green/teal**). The player's outfit is muted and dark, like Bodhi's; only the FX carry color.

## 1.1 Character Names

| Name | Role | Asset prefix | Notes |
|---|---|---|---|
| **Bodhi** | The seated hooded boss | `bodhi_*` | Body, face eye, and the five arms as a set. |
| **Sattva** | The five spectral arms behind Bodhi | `bodhi_arm_0..4` (`sattva_*` if renamed) | Each arm carries one palm eye. Referred to as "Sattva arms" in the design. |
| **Branch** | The player archer in the foreground | `branch_*` | Body, antlers, hip quiver, and bow. |

Filenames keep their current prefixes until a rename is planned; this table is the reference for what each name means.

## 2. Source Assets (audited 2026-12-10)

| File | State | Notes |
|---|---|---|
| `Bodhi.glb` | 1 mesh, ~1.01M verts / 1.84M tris, **no skeleton, no animations** | gltfpack output (KHR_mesh_quantization, EXT_texture_webp, KHR_texture_transform). Bounds ≈ 1.9 × 1.8 × 0.74 units. |
| ↳ textures | 3 × 2048² webp (color, metal/rough, normal) | AI-generated atlas with **1,034 UV islands**, which makes painting or UV-space effects impractical. Eyes are **painted** into the color map. |
| ↳ topology | 5 arms **fused** into the back of the torso | Each arm must be cut away and given its own mesh before rigging. |
| `Hooded Figure with Shadow Hands.png`, `Hooded Specter with Glowing Eyes.png` | Concept art | Reference for color, glow and silhouette. |
| `assets/source/Branch/branch t pose.glb` | Branch body in T-pose, **1 merged mesh, 1.07M tris, 30.5 MiB**, no skeleton or animations. Antlers, quiver and arrows are fused with the body. Bounds ≈ 1.70 × 1.90 × 0.41 units. |
| `assets/source/Branch/Bow.glb` | Branch bow, **1 merged mesh, 152k tris, 8.3 MiB**, no skeleton. Bounds ≈ 0.39 × 1.90 × 0.03 units. |
| `assets/source/Branch/*.png` | Branch concept art (`Neon Spectral Archer.png` and two variants). Reference for glow colour and silhouette. |

## 3. Tooling

- **Web:** Vite, TypeScript (ES2022), `three`, `postprocessing` (bloom, vignette, color grading), meshopt-compressed GLB (`GLTFLoader` and `MeshoptDecoder`).
- **Blender 5.3:** asset scripts live in `tools/blender/` and run headless:
  `blender -b <file.blend> -P tools/blender/<script>.py -- <args>`
  Claude may run them in its own workspace or hand them to the user. **Every Blender checkpoint must produce evidence:** renders or turntables saved to `docs/progress/<checkpoint>_*.png`, plus an entry in the Progress Log (§9).
- **Python helpers:** Python 3.10+, type hints, `ruff` and `pytest` for any pure-Python logic outside `bpy`.
- **Large binaries:** Git LFS for `*.glb`, `*.gltf`, `*.blend`, `*.webp`, `assets/**/*.png` and `docs/progress/*.png` (rules in `.gitattributes`). Requires `git-lfs` and `git lfs install` on each machine. The original `Bodhi.glb` was moved into LFS by a history rewrite (`git lfs migrate import`); the plan file is plain text and must not be in LFS.
- **Hosting:** standalone static site on **Cloudflare Pages** (`npm run build` → `dist/`). Pages limits each file to **25 MiB**, so every shipped asset in `public/` must stay under that (target: each GLB < 5 MiB). The original 50 MB `Bodhi.glb` is source-only and never shipped.

### Target layout
```
assets/source/        original GLB + concept art (untouched)
assets/work/          .blend working files
public/models/        exported, optimized GLBs used by the game
tools/blender/        bpy scripts (decimate, separate, rig, bake, export)
docs/progress/        evidence renders/screenshots per checkpoint
src/
  main.ts
  core/        renderer, loop, assets, input (desktop + touch)
  camera/      camera rig: menu, OTS aim, free cam, cinematic
  ui/          floating 3D menu, reticle, counters, touch controls
  game/        state machine, modes, config (tunables)
  actors/      player, bodhi, arm, pawn, arrow
  fx/          shaders (spectral, dissolve, eye), particles, post
  audio/
tests/         vitest — state machines & pure logic
```

## 4. Game Design

### 4.1 Top-level states
`BOOT → MAIN_MENU → {VOLLEY | ENDLESS | FREE_CAM | CREDITS} → PAUSED ⇄ PLAYING → GAME_OVER | VICTORY → MAIN_MENU`

### 4.2 Floating menu (3D, diegetic)
- Options: **Volley**, **Endless**, **Camera**, **Credits**.
- Shown at scene start beside the player in full-body idle view. Hidden during gameplay.
- **Pause:** the menu reappears off to the **right**, with large **spectral "PAUSED" text in the midground** (between player and Bodhi). Gameplay time stops; shader and idle time keep running at reduced speed.
- Reappears after Game Over or Victory.

### 4.3 Modes
- **Volley:** a finite real-time encounter. It is won by killing Bodhi through the face eye and lost when a pawn reaches the player.
- **Endless:** the same loop with no victory. Stage thresholds keep climbing (13, 15, 17, …). Bodhi's 5th face hit **revives** it instead of killing it, and each revive raises pawn toughness by **one tier** (cycle 1: tier 1, cycle 2: tier 2, cycle 3+: tier 3). Tier caps at 3; from cycle 4 on, each revive instead **shortens the base summon interval** (`endlessSummonSpeedupPerRevive`). A **floating counter** shows score (pawns destroyed, hands destroyed, face hits, stage). Ends only in Game Over.
- **Camera (free cam):** fly or orbit around the scene. AI keeps idling; no combat.
- **Credits:** scrolling spectral text in the midground.

### 4.4 Core loop (stage-based)
Bodhi has **5 HP** (face-eye hits). Each stage `n = 1..5` works like this:

1. **Pawn phase.** Hands summon pawns onto the floor between Bodhi and the player. **Up to 12 pawns** can be active and marching at once, and one hand may place several. While this phase lasts, **every hand is invulnerable** (eyes shielded or half-lidded).
2. **Threshold.** After destroying **`2n + 1` pawns this stage** (3, 5, 7, 9, 11), **one intact hand becomes vulnerable**: its palm eye opens fully and glows brighter. Pawns keep coming.
3. **Hand phase.** A vulnerable hand takes **3 hits** to destroy. Each hit triggers hurt/recoil; destruction triggers the dissolve.
4. **Glower window.** Destroying a hand makes Bodhi's **face eye open in an angry glower** for a brief window (`faceWindowSec`). **One hit** in that window removes 1 Bodhi HP and advances the stage.
5. **Window missed** (a **reset**): the stage's pawn counter resets to 0 and the stage repeats.
6. **Hydra regrowth.** Destroyed hands **regrow after a timer** (`handRegenSec`). If every hand is destroyed at once, the next threshold waits for a regrowth.
7. **Escalation.** Summon interval shortens with each hit taken by a hand and each hand destroyed (`summonSpeedupPerHandHit`, `summonSpeedupPerHandKill`). It's partly restored when a hand regrows.

**Pawns:** three ornament tiers with **1 / 2 / 3 HP** (plain, crowned, ornate). **Volley uses tier 1 only**; tiers 2–3 appear only in **Endless**, after Bodhi revives. A hit that doesn't destroy a pawn **staggers** it, pausing its march. Pawns march toward the player's **current position**, so repositioning in the arena changes their approach and is a defensive tactic.

**Lose:** **any single pawn reaching the player** → Game Over.
**Win (Volley):** Bodhi HP reaches 0 → Victory.

**Minimum perfect Volley: exactly 55 shots.** That's pawns 3+5+7+9+11 = **35** (all tier 1), hand hits 5×3 = **15** and face hits **5**. Every missed glower window resets the stage, which adds shots.

### 4.5 Endings
- **Game Over:** player death/collapse animation; the camera pulls out to frame the collapse; a filter is applied (desaturate, red vignette, grain) and a Game Over message appears; then the menu.
- **Victory:** Bodhi death animation (arms dissolve, figure slumps, face eye fades); the scene is **relit in the player's colors**; the camera pulls out to a victory message; then the menu.

### 4.6 Controls
| Action | Desktop | Mobile |
|---|---|---|
| Enter/exit aim (OTS zoom) | Hold RMB | Aim toggle button |
| Look/aim | Mouse (pointer lock in aim) | Drag on right half of screen |
| Fire | LMB | Fire button (auto-nock after) |
| Pause | Esc | Pause button (top corner) |
| Move (arena) | WASD | Left stick |
| Free cam | WASD + mouse, Q/E up/down | Left stick move, right drag look |
| Menu select | Click / hover | Tap |

The player is **third-person**, with an over-the-shoulder follow camera by default. The player moves within the arena (see §4.8). Aiming zooms in with a narrower FOV; drawing and firing happen in the zoomed view, so the player can target approaching pawns and Bodhi's eyes while repositioning.

### 4.7 Tunables
All numbers live in `src/game/config.ts`. Fixed by design: `bodhiHp = 5`, `handHp = 3`, `pawnHpByTier = [1, 2, 3]`, `maxActivePawns = 12`, `stageThreshold(n) = 2n + 1`, `faceHitsPerWindow = 1`, `pawnReachIsFatal = true`. To tune by playtest: `faceWindowSec`, `handRegenSec`, base summon interval, `summonSpeedupPerHandHit`, `summonSpeedupPerHandKill`, Endless pawn tier per revive cycle, `endlessSummonSpeedupPerRevive` (applies after the tier cap), march step length and cadence, stagger time, arrow speed, gravity, nock time, and the Endless escalation curve.

### 4.8 Arena movement
- The player and pawns move in a large square arena. Its width is 2× Bodhi's arm span (arms reach ≈ 10 m, so the arena is ≈ 20 m per side). Bodhi sits at the far end of the arena, out of reach except by arrows. Walk speed, strafe speed, turn rate and the arena half-width are tunables in `src/game/config.ts`.
- Movement is slower while aimed (`aimMoveSpeedFactor`), so repositioning and precise aiming trade off.
- Start values are placeholders until playtest: arena half-width 10 m (20 m square), walk about 2 m/s, aim-walk factor about 0.4.
- Pawns re-target toward the player's position each march step. Keeping distance and cutting pawn paths is the defensive play.

## 5. Visual & Technical Direction

### 5.1 Scale
Player ≈ 1.8 m. Bodhi seated ≈ 7–8 m tall, arms reach ≈ 10 m wide. Pawn = player height. Player-to-Bodhi distance ≈ 18–22 m at the arena's starting point. The arena is a 20 m square, twice Bodhi's ≈ 10 m arm span, with Bodhi at its far end (§4.8). The half-width is a tunable.

### 5.2 Lighting
- Exponential fog. One very dim overhead area/hemisphere fill. One soft shadow-casting spot from above.
- Emissive materials + **bloom** do most of the lighting. Only a small budget of real point lights: the face eye, the nearest hand eyes, the player's bow, and pawn eyes nearest the player.
- Color script: Bodhi red/orange (#ff5a1f eyes, #6b0f14 arm glow); player FX green/teal (starting values #3dff9a, #19d3c5), with a muted dark outfit. Victory relight crossfades the scene grade and the light colors from red to green/teal.

### 5.3 Shaders
- **Spectral arm:** object-space noise for flowing dark-red smoke; fresnel rim glow; vertex displacement wriggle along arm length; alpha-fringe smoke wisps.
- **Body:** baked normal map from the high-poly mesh; desaturated base; subtle rim light; breathing sway in the vertex shader.
- **Eyes:** separate meshes replacing the painted eyes. Pulsing emissive slit pupil, blink/close via shader uniform, white flash on hit.
- **Dissolve:** noise-threshold edge glow, used for hand death, regeneration, pawn death and Bodhi death.
- **Pawn:** `LatheGeometry` silhouette with a spectral translucent material, an inner glow and an eye. Ground contact glow decal. **Ornament tiers** that read at a glance: tier 1 is a plain pawn; tier 2 adds a collar ring and a crown band; tier 3 adds a spiked crown and floating runes. Each tier's ornament pieces shatter off as it loses HP.
- **Post:** bloom, vignette, film grain, and per-state color grading (pause, game over, victory).

### 5.4 Performance budgets
| | Desktop | Mobile |
|---|---|---|
| Bodhi body | ≤ 40k tris | ≤ 20k tris |
| Each arm | ≤ 12k tris | ≤ 6k tris |
| Player | ≤ 30k tris | ≤ 15k tris |
| Real point lights | ≤ 4 | ≤ 2 |
| Draw calls | < 150 | < 80 |
| Pixel ratio cap | 2 | 1.5 |
| Bloom | full-res chain | half-res |
| Target fps | 60 | 30–60 |

Mobile/desktop quality tiers are chosen at boot and can be overridden in settings.

## 6. Animation & Rigging

### 6.1 Bodhi arms (×5): Blender script plus procedural motion
- **Rig (script `tools/blender/rig_arms.py`):** fit a curve along each arm's centerline, place a 12–16 bone chain, add palm + 5 fingers × 3 bones, and an `eye_socket` bone in the palm. Assign weights automatically and normalize them.
- **Authored clips (Blender):** `idle_reach`, `summon_place` (can place several pawns in one gesture), `vulnerable_present` (hand opens toward the player), `hurt`, `death`, `regen_emerge`.
- **Procedural layers (Three.js):** per-bone noise rotation (wriggle) with a phase offset along the chain; finger curl noise; a hit recoil impulse (spring); vertex-shader surface writhe.
- **Hit target:** a sphere collider parented to `eye_socket`.

### 6.2 Bodhi body
Static mesh. Shader-driven breathing. A `death` sequence (slump plus dissolve) built from a simple spine/head rig, or a shader + transform tween if a rig is overkill.

### 6.3 Pawns
No rig. Procedural march: pivot about the leading base edge (tilt ~20°), rotate forward, settle with overshoot, repeat. Stagger = backward tilt plus a pause. Death = crack plus dissolve. Spawn = rises from a floor glow, synced to the hand's `summon_place` event.

### 6.4 Player (pending model)
- Rig via AccuRIG/Mixamo, or a Blender Rigify script if needed.
- Clips (Mixamo source, 2026-12-12 decision): `idle` (Standing Idle 01), `aim_hold` (Standing Aim Idle 01), `aim_walk_fwd` / `aim_walk_back` / `aim_walk_left` / `aim_walk_right` (Standing Aim Walk *), `run_fwd` (Standard Run, unarmed), `run_back` (Running Backward, unarmed), `strafe_left` / `strafe_right` (Left Strafe / Right Strafe, unarmed), `run_stop` (Run To Stop, unarmed stop transition), `drawn_run_fwd` / `drawn_run_back` / `drawn_run_left` / `drawn_run_right` (Standing Run * (1), bow held, slow), `equip_bow` (Standing Equip Bow), `unequip_bow` (Standing Disarm Bow (1)), `turn_left` / `turn_right` (Standing Turn 90 *), `nock_draw` (Standing Draw Arrow, nock and draw as one clip), `release` (Standing Aim Recoil), `death_fwd` / `death_back` / `death_left` / `death_right` (Standing Death * 01, directional on hit kill), `victory` (Victory). No `hit_react` (hit kill goes straight to `death`). The four `death_*` clips keep about 1 m of root drift on purpose: the body crumples and the drift is the fall. Locomotion: unarmed moves use `run_fwd` / `sprint_fwd`; the bow-drawn state uses `aim_walk_*` when zoomed and `drawn_run_*` when not zoomed. Equip and unequip wrap the drawn state. Rigid parts follow bones through 100% vertex weights (rigid skin, not bone parenting): antlers on `mixamorig:Head`, quiver on `mixamorig:Hips`. The separate eye part is dropped: the separation pulled stray glow fragments, and the eye glow stays on the body's face. Eye glow and antler glow are tuned in the debug page, not in the GLB (the quiver sits at the hip, where it was cut from the body). Locomotion and idle clips are exported **In Place**; the game drives root motion. Aim clips layer `aim_hold` on the upper body (spine up) over the legs.
- Upper-body **aim offset**: spine and arm bones are rotated toward the reticle point on top of `aim_hold`.
- Glowing antlers, bow string and arrow use emissive materials; the bow light is one of the real point lights.

### 6.5 Camera rig
States: `menu_fullbody`, `ots_follow` (default third-person over-the-shoulder, follows the player while moving), `ots_aim` (zoomed in with a narrower FOV, offset over the right shoulder, while RMB is held), `free_cam`, `cinematic_gameover`, `cinematic_victory`. Transitions use critically damped springs on position, look target and FOV.

## 7. Milestones & Checkpoints

Every checkpoint ends with its **verification commands** and, for visual work, **evidence in `docs/progress/`**.

### M0 — Asset pipeline
- **M0.1** Repository layout & asset audit: create the target layout, move source assets into `assets/source/`, set up Git LFS rules, write the audit tool `tools/audit_glb.py` (tris, bounds, materials, budgets). *Evidence:* `docs/progress/M0.1_source_audit.json` + `docs/progress/M0.1_source_views.png`. *Deviation:* the audit is standard-library Python rather than `bpy`, so it runs without Blender; Blender starts at M0.2.
- **M0.2** Decimate the body to budget; weld seam vertices first (source has ~179k open edges); bake color + tangent normals at 4096 px. *Evidence:* `docs/progress/exp_tex4k/` renders, `assets/work/exp_tex4k/M0.2_bake_stats.json`. *Known polish:* small seam marks on shoes (later UV/cage tuning).
- **M0.3** Separate the 5 arms from the body (`tools/blender/separate_arms.py`). *Evidence:* exploded-view render with each arm colored. *Follow-up (before M3):* open rims capped (done); arm-root reassignment closed as not needed (see progress log).
- **M0.4** Eye placement: empties for 5 palm eyes + face eye; remove or cover the painted eyes. *Evidence:* render with eye markers.
- **M0.5** Export pipeline `tools/blender/export.py` → `public/models/bodhi_body.glb`, `bodhi_arm_[0-4].glb` (meshopt). *Evidence:* file sizes + gltf-transform inspect output.

### BP0 — Branch (player) asset pipeline
Mirrors M0 for the player. Must finish before Mixamo rigging (M4.1).
- **BP0.1** Audit: `tools/audit_glb.py` on `branch t pose.glb` and `Bow.glb`, with budgets. *Evidence:* `docs/progress/BP0.1_branch_body_audit.json`, `docs/progress/BP0.1_branch_bow_audit.json`.
- **BP0.2** Weld seams and decimate the body to 20k tris (leaves room in the 30k player budget for antlers, quiver and bow); bake colour and tangent normals at 4096 px. *Evidence:* `assets/work/branch_body/M0.2_bake_stats.json`, `docs/progress/branch/M0.2_*.png`.
- **BP0.3** Separate antlers and hip arrows from the body by glow colour (`tools/blender/separate_branch.py`); the quiver leather stays on the body. Eye glows stay on the body. Cap openings. *Evidence:* `assets/work/branch_body/BP0.3_split_stats.json`, `docs/progress/branch/BP0.3_*.png`.
- **BP0.4** Decimate the bow to ≤ 5k tris; keep it a separate asset with its own atlas. *Evidence:* render.
- **BP0.5** Export `public/models/branch_body.glb`, `branch_antlers.glb`, `branch_arrows.glb`, `branch_bow.glb` (meshopt, each < 5 MiB). *Evidence:* inspect output and file sizes.
- **BP0.6** Mixamo: upload the body without loose parts, auto-rig, download FBX, convert to GLB in Blender, confirm the skeleton. *Evidence:* skeleton check render. **Status:** first rig succeeded before the quiver was cut out; the body changed (quiver hole filled, Non Manifold 0/8,534), so re-export `tools/blender/export_mixamo_fbx.py` and re-rig.
- **BP0.7** Replace the rough arrows from the body with newly crafted arrows: a quiver set (5–6 arrows) and bow-string arrow. Leave the separated `branch_arrows` for reference only. *Evidence:* arrows render in quiver and on bow.

### M1 — Scene foundation
- **M1.1** Vite + TS + ESLint/Prettier + Vitest scaffold.
- **M1.2** Renderer, loop, quality tiers, asset loader, resize/DPR handling.
- **M1.3** Room (floor, walls, fog), lighting rig, post stack (bloom, vignette).
- **M1.4** Static Bodhi body + arms placed at scale; debug orbit camera. *Evidence:* screenshot.

### M2 — Shading
- **M2.1** Spectral arm material (noise smoke, fresnel rim).
- **M2.2** Eye shader + eye meshes (pulse, close, hit flash).
- **M2.3** Dissolve shader (shared).
- **M2.4** Body shading + breathing. *Evidence:* screenshots/short capture per step.
- **M2.5** Shader and environment check, in the game build. Covers every Bodhi shader that exists by this point (arms, eyes, body, and dissolve and breathing if M2.3 and M2.4 are done). Shows the eye close and the hit flash on the face eye and the arm eyes, driven by `EyeController` (`src/fx/eye-state.ts`) through a debug trigger until M5 adds real hits. Tunes the environment: key, rim and ambient light, fog density and bloom in `src/game/config.ts`, judged against the figure. *Evidence:* `docs/progress/M2.5_*.png` captures of eye close, eye hit flash, and the full figure under game lighting, with the tuned values recorded in the progress log. Gate: the user accepts the captures before M3 starts. **Debug menu (built):** press D to show or hide a debug panel on the right side of the screen. While it is shown, the arrows select and adjust, Enter toggles or runs, and R resets everything. Covers eye close and flash, eye pulse, dissolve progress and glow, arm smoke and rim, body saturation, rim and breathing, and the room key, rim and ambient light, fog and bloom. Toggles are debug-only and sit in a separate module (`src/debug/`), so they leave the shipped behaviour unchanged.

### M3 — Arm rigging & motion
- **M3.1** ✅ Rig per arm: spine chain, palm, 15 finger bones, automatic weights, hand reweighting and parenting (`tools/blender/fix_hand_weights.py`, `tools/blender/parent_bones.py`, `tools/blender/split_arms.py`). Hand-placed bones were used because the automatic finger finder (`rig_arms.py`) never found fingers. *Evidence:* `docs/progress/M3.1_hand_weights_*.json`, `docs/progress/M3.1_parenting_*.json`, `assets/work/rig/arms/bodhi_arm_k_parented.blend`, bend tests in chat.
- **M3.2** Authored clips in Blender; export. *Built:* long arms (nexus rule), idle levels (passive, mid, dynamic), ground slam per arm, and the export (`tools/blender/export_arm_clips.py` → `public/models/bodhi_arm_k_rig.glb` + `.json`). Rules and requirements for all arm clips: `docs/arm_motion_rules.md`. Awaiting the user's review in the dev page.
- **M3.3** Three.js `Arm` actor: clip playback + procedural wriggle + recoil spring. *In progress:* clip playback, the RNG idle schedule, the live hand check with yield, the slam and the nexus clip are built (`src/actors/`), shown in `/bodhi-clips.html` (rules doc section 9). Not yet in the game figure; wriggle and recoil spring not started.
- **M3.4** Arm state machine (IDLE / SHIELDED / SUMMONING / VULNERABLE / HURT / DESTROYED / REGENERATING) with unit tests.

### M4 — Player & camera
- **M4.1** Branch import from BP0 outputs (`branch_*.glb`), Mixamo rig (BP0.6), locomotion and combat clip retargeting, quiver and bow attached to bones.
- **M4.2** Camera rig states (`ots_follow`, `ots_aim`) + damped transitions.
- **M4.3** Floating 3D menu (Volley, Endless, Camera, Credits) + menu camera.
- **M4.4** Input layer: desktop + touch controls, arena movement (§4.8), RMB/touch aim.

### M5 — Combat
- **M5.1** Aim mode: OTS zoom, reticle, aim offset.
- **M5.2** Arrow projectile (swept raycast, gravity, trail) + draw/nock/release cycle.
- **M5.3** Hit detection vs eye colliders and pawns; hit FX.

### M6 — Pawns
- **M6.1** Pawn mesh + material + eye, three ornament tiers (1/2/3 HP) with ornament loss per hit.
- **M6.2** Procedural march, stagger, death; spawn synced to `summon_place`.
- **M6.3** Pawn manager (≤ 12 active, multi-placement per summon, tier 1 in Volley, Endless tier = revive cycle, reach-player = Game Over, escalating cadence), with unit tests.

### M7 — Encounter loop & modes
- **M7.1** Game state machine + mode rules (Volley, Endless), with unit tests.
- **M7.2** Stage director: per-stage pawn threshold (`2n + 1`) → vulnerable hand → glower window → Bodhi HP; reset on a missed window; hydra regrowth; unit test that a perfect Volley takes exactly 55 shots.
- **M7.3** Pause (menu right + midground spectral text), Free Cam, Credits.
- **M7.4** Game Over sequence (player collapse, filter, pull-out).
- **M7.5** Victory sequence (Bodhi death, relight in player colors, pull-out).
- **M7.6** Endless counter + escalation.

### M8 — Polish
Audio, damage reactions, mobile tuning, loading screen, accessibility (sensitivity, aim assist toggle), performance pass.

## 8. Verification Commands

```bash
# Web
npx tsc --noEmit
npx eslint . && npx prettier --check .
npx vitest run
npm run build

# Python helpers (outside bpy)
ruff check tools/ && pytest tools/

# Blender (headless)
blender -b -P tools/blender/<script>.py -- <args>
npx @gltf-transform/cli inspect public/models/<file>.glb
```

## 9. Progress Log
| Date | Checkpoint | Evidence | Notes |
|---|---|---|---|
| 2026-12-10 | Planning | — | Source asset audit (§2); plan created. |
| 2026-12-10 | Planning | — | Design answers folded in: stage loop, HP values, colors, Cloudflare Pages. |
| 2026-12-10 | Planning | — | Assumptions confirmed; Volley = tier-1 pawns (55 shots), Endless tiers rise per revive. |
| 2026-12-10 | Planning | — | Endless tier capped at 3; later revives speed up summoning. Design locked. |
| 2026-12-10 | M0.1 ✅ | `docs/progress/M0.1_source_audit.json`, `docs/progress/M0.1_source_views.png` | Layout created; sources in `assets/source/`; LFS rules set; audit: 1.84M tris, 1 merged mesh, no rig, 48.4 MiB (source-only; over Pages 25 MiB limit). |
| 2026-12-10 | M0.2 ✅ | `assets/work/exp_tex4k/` (blend, textures, stats), `docs/progress/exp_tex4k/` (renders) | Body decimated to 40,000 tris, 4096 px color + tangent normal. Source had 178,598 open edges at seams; welding closed all of them (0 after weld and after decimation). Rejected: 2048 px (laces unresolved), 80k tris (over desktop body budget; not needed once textures were raised). Known polish: small seam marks on shoes. |
| 2026-12-10 | M0.3 ✅ (accepted by user after visual review) | `docs/progress/M0.3_split_rest.png`, `M0.3_split_rest_side.png`, `M0.3_split_exploded.png`, `M0.3_split_exploded_side.png`, `assets/work/M0.3_split_stats.json` | Arms separated by chroma-normalised redness (thr 0.2) and geodesic Voronoi from one seed per hand (k-means over distal verts). Arms 4.4k–4.8k tris each; body 17.1k tris. Open edges after cap: body 52; arms 3–122 (rims at the cut). Settings: `--red-thr 0.2 --max-gr 0.3 --min-island 200` (warm skin and glowing eyes are excluded; eye islands dropped and replaced by eye meshes in M0.4). Known: arm rims not fully capped (0–81 open edges per arm); dark patches on the torso in side view suspected to be light spill from emissive arm materials, to verify. Accepted visually; cleanup of rims and verification of torso spill to be checked before rigging (M3). Palm and face eye islands were removed, leaving eye-shaped holes to cover in M0.4. |
| 2026-12-10 | M0.3 owner fix ✅ | `assets/work/bodhi_parts.blend`, `assets/work/M0.3_split_stats.json` | Each arm is one connected piece; one hand seed per arm; face counts 4.3k–4.8k. The M0.4 owner lookup had used the nearest surviving vertex, which could belong to a neighbour (palm eyes sit in islands dropped in M0.3). Owners now come from the nearest hand seed, one eye per arm. Arm rims and torso-spill checks remain open before M3. |
| 2026-12-10 | M0.4 ✅ | `assets/work/bodhi_parts_eyes.blend`, `assets/work/M0.4_eyes_stats.json`, `assets/work/M0.4_eye_candidates.json`, `docs/progress/M0.4_markers_front.png`, `docs/progress/M0.4_markers_side.png` | Six eyes: palms on arm_2 (top), arm_3 (upper right), arm_1 (upper left), arm_4 (lower left), arm_0 (lower right); face on body. Found as glowing orange blobs in the colour texture; only direct UV hits kept. Face eye placed from a camera ray through the hood glow (hits the body interior, which is hollow). Still to check: a render of `bodhi_parts_eyes.blend` showing the eyes. Parts file still holds `bodhi_body_lo` / `bodhi_body_lp` copies; export must skip them. |
| 2026-12-10 | M0.3 caps ✅ | `assets/work/bodhi_parts.blend`, `assets/work/M0.3_split_stats.json`, `docs/progress/M0.3_split_*.png` (regenerated) | Arm roots and body openings now closed with centre fans per loop, with pinch loops split. After triangulation: 0 open and 0 non-manifold edges on all six parts; winding consistent; body 17,368 tris, arms 4,388–4,862 tris. Seeds and face counts unchanged. Still open before M3: reassign arm-root faces currently labelled body, and verify torso spill in side view. |
| 2026-12-10 | M0.5 ✅ | `public/models/bodhi_body.glb`, `public/models/bodhi_arm_0..4.glb`, `docs/progress/M0.5_inspect_*.txt`, `assets/work/M0.5_export_stats.json` | Exports body and five arms (meshopt, webp), each arm with its own eyes; face eye on body. Sizes: body 0.53 MiB, arms 0.39–0.41 MiB (limit 25 MiB, target 5 MiB). No tangent or validity warnings after triangulation. Baked colour and normal from M0.2 are shared by all parts; the spectral arm material comes in M2. |
| 2026-12-10 | M1.1 ✅ | `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`, `index.html`, `src/main.ts`, `src/core/app.ts`, `tests/app.test.ts` | Vite 8, TypeScript 6 (strict, ES2022, bundler resolution), Vitest 5, ESLint 10 flat config with typescript-eslint, Prettier 3 with eslint-config-prettier. Scripts: dev, build (typecheck then vite build), typecheck, lint, format, format:check, test, test:watch. Checked in a workspace copy: typecheck, lint, format:check, 2 tests passing, and build all green; 0 npm vulnerabilities. Installing on the PC still needs `npm install`. three and postprocessing come in M1.2. |
| 2026-12-10 | M1.2 ✅ | `src/core/quality.ts`, `src/core/device.ts`, `src/core/loop.ts`, `src/core/renderer.ts`, `src/core/assets.ts`, `src/main.ts`, `tests/quality.test.ts`, `tests/loop.test.ts` | Renderer (sRGB, ACES tone mapping, shadows on, DPR capped per tier), fixed-step loop (1/60 s, frame clamp 0.25 s, render alpha), ResizeObserver binding, GLB loader with meshopt decoder and per-URL cache. Quality tiers: phones low, ≤4-core desktops medium, others high. three 0.187 and postprocessing 6.39 added; @lumenspero/balk2 kept. Checked in a workspace copy: typecheck, lint, format, 12 tests, and build all pass. Visual evidence comes with M1.4 (body loads in the scene). |
| 2026-12-10 | M1.3 ✅ | `docs/progress/M1.3_stage.png`, `src/game/config.ts`, `src/game/room.ts`, `src/game/stage.ts`, `src/fx/lighting.ts`, `src/fx/post.ts` | Room (dark floor, back and side walls, exponential fog), lighting rig (dim ambient, cool key with shadows sized per tier, teal rim), post stack (scene, bloom on medium and high, vignette). `Stage` class ties renderer, room, lights and post together. Checked in a headless browser: body loads, eye glow blooms, rim light shows. Body-only mesh spans y -0.90 to 0.15 (no arms), so the full-figure audit bounds are kept for the floor only. Camera framing is temporary; M1.4 adds the arms and sets the view. |
| 2026-12-10 | M1.4 ✅ | `docs/progress/M1.4_figure.png`, `src/game/figure.ts`, `src/game/figure-urls.ts`, `src/camera/debug-orbit.ts`, `src/game/config.ts`, `src/game/stage.ts`, `src/main.ts`, `tests/figure.test.ts` | Static figure: `loadFigure()` loads the body and five arms (`bodhi_arm_0..4.glb`) into one `bodhi` group, shadows on, shared figure space (no offsets). Debug orbit camera (OrbitControls, damping, distance limits from `CAMERA` config) for inspection; it is replaced by the camera rig in M4.2. Checked in a workspace copy: typecheck, lint, format, 19 tests, and build all pass. Headless browser screenshot shows the full figure, six parts visible with eyes glowing and floor shadow. Chrome's blocked Google host in the log is unrelated. |
| 2026-12-11 | M0.6 ✅ (body rebuild, replaces the cleanup pass) | `docs/progress/M0.6_shoulders_scene.png`, `assets/work/body_v3/figure_shoulders.blend`, `tools/blender/shoulder_arms.py`, `tools/blender/finish_figure.py`, `public/models/bodhi_body.glb`, `public/models/bodhi_arm_0..4.glb` | New body from `bodhi_no_arms.glb`: head removed, hood void, opening capped. Arms at the original upper-back locations, each tapering from its root into a shoulder that ends at one shared point on the spine (`--nexus-drop 0.14`). Eyes reused from the palm and hood positions; body and arms use separate atlases (body_v2 bake and the M0.2 atlas). Gum sole step dropped: the new model has no laces on the sole. Checked in a Three.js viewer that loads the exported GLBs with textures and all six eyes. Not yet checked in the game build. Eyes are static nodes until M3 parents them to the palms. |
| 2026-12-11 | M2.1 ✅ (arms matched to `assets/source` reference art; eyes rebuilt as a flaming iris with a tapered slit, matched to the attached Eye of Sauron reference; no edge darkening; rounded eyes; each arm eye's slit aligned to a line from the palm along the middle finger (five fingertips found per hand, middle one by angle), face eye turned to face forward with a vertical slit and enlarged 1.5x (`docs/progress/M2.1_eye_alignment.png`)) | `docs/progress/M2.1_spectral_arms.png`, `src/fx/spectral-arm.ts`, `src/fx/eye-material.ts`, `tests/spectral-arm.test.ts`, `tests/eye-material.test.ts`, `src/game/figure.ts`, `src/game/config.ts`, `src/main.ts` | Matched to "Hooded Specter with Glowing Eyes" and "Hooded Figure with Shadow Hands": arms are a near-black maroon with a thin red rim and faint red smoke; the stage rim light is red-orange (teal and green are the archer's). Eyes are small pointed almonds in amber-orange with a black vertical slit pupil, drawn from the eye's facing normal (pulse, eyelid and hit flash are uniforms for the rest of M2.2). Applied to the five arms and every eye; the body keeps its own material. `main.ts` advances both clocks each frame. Checked in a workspace copy: strict typecheck and 9 tests pass. Viewer render (grey background, so the game's near-black will read darker) shows dark arms with red rims and amber eyes. Not yet checked in the game build, where bloom sets the eye glow. |
| 2026-12-10 | M0.3 open items ✅ | `docs/progress/M0.3_open_items_views.png`, `docs/progress/M0.3_open_items_side.png` | Torso spill: measured with arm glow on vs off. In the side view the glow tints body pixels (mean +10 luminance, p99 +80), but the dark patches on the hood and chest appear with the glow off too, so they are body shading, not spill. Arm roots: they meet the body at the shoulders with no visible gap in front, side, back or below views. Body faces near the roots are mostly dark hoodie fabric (median redness 0.02–0.09), not skin, so recolouring them by the skin rule would move hoodie onto the arms; no reassignment made. Re-check the root join when the arms are weighted in M3. |
| 2026-12-11 | Planning | — | M2.5 added: shader and environment check in the game build, covering eye close and hit flash, all Bodhi shaders and the room lighting and fog. Active checkpoint moved from M0.4 (stale) to M2.5. |
| 2026-12-11 | M2.2 (drivers) | `src/fx/eye-state.ts`, `tests/eye-state.test.ts`, commit `b848209` | `EyeController` drives the eyelid (`uOpen`), per-eye hit flash (`uFlash`) and pulse amplitude; 8 tests added. Not yet shown in the game build; the visual evidence moves to M2.5. |
| 2026-12-11 | M2.3 (built) | `src/fx/dissolve.ts`, `tests/dissolve.test.ts`, `src/fx/eye-material.ts`, `src/game/figure.ts` | Shared dissolve: world-space noise threshold with a glowing front, patched into arm and body standard materials and the eye shader. Each part root has its own front (`applyDissolve`, `setDissolve`, clamped 0..1). Not yet triggered by any game event (M3, M5). Tests and typecheck written; vitest run on PC pending. Visual evidence moves to M2.5. Known gap: the shadow depth pass does not dissolve, so a dissolving part still casts a full shadow. |
| 2026-12-11 | M2.4 (built) | `src/fx/body-shading.ts`, `tests/body-shading.test.ts`, `src/game/config.ts` (`BODY_SHADING`), `src/game/figure.ts`, `src/main.ts` | Body material keeps the baked colour and normal maps; desaturated to 0.35, faint red rim from behind, slow breathing sway as a vertex offset (0.012 units at 0.9 rad/s). The sway is not in the shadow depth pass, which is invisible at this size. Tests written; vitest run on PC pending. Visual evidence moves to M2.5. |
| 2026-12-15 | M3.1 ✅ | `assets/work/rig/arms/bodhi_arm_0..4_parented.blend`, `docs/progress/M3.1_hand_weights_*.json`, `docs/progress/M3.1_parenting_*.json`, `tools/blender/split_arms.py`, `tools/blender/fix_hand_weights.py`, `tools/blender/parent_bones.py` | Five arms rigged by hand (spine, palm, 15 finger bones per arm), each split to its own file, hand weights and parenting applied per arm. Arm 4 thumb bones (12, 13) added to the hand set explicitly. Bend tests look clean on all arms. `rig_arms.py` automatic finger finder unused. |
| 2026-12-15 | M3.2 idle loop (built, not exported) | `docs/arm_motion_rules.md`, `assets/work/anim/idle_schedule.json`, `assets/work/anim/bodhi_loop_avoid.blend`, `assets/work/anim/idle_yield.json`, `docs/progress/M3.2_loop_avoid.json`, `tools/blender/idle_schedule.py`, `tools/blender/idle_arm.py`, `tools/blender/combine_idle_check.py`, `tools/blender/avoid_collisions.py` | 90 s loop, passive / mid / dynamic per arm, seeded schedule with no two neighbouring arms active. Hand capsule check: every red frame treated as a real hit; the yield pass clears all of them (0 red left, no rest contact). Four arms hold at rest on 63–90 frames. Collision requirement for future combat clips recorded in the rules doc. User reviewed in the viewport. |
| 2026-12-18 | M3.2 export, M3.3 runtime (built) | `tools/blender/export_arm_clips.py`, `public/models/bodhi_arm_0..4_rig.glb` and `.json`, `src/actors/arm-idle.ts`, `src/actors/hand-capsules.ts`, `src/actors/bodhi-arm-rig.ts`, `src/actors/bodhi-arms.ts`, `src/fx/spectral-arm.ts` (nexus clip), `bodhi-clips.html`, `src/debug/bodhi-clips.ts`, `tests/arm-idle.test.ts`, `tests/hand-capsules.test.ts`, `tests/bodhi-arm-rig.test.ts` | Each long arm exported with idle_passive, idle_mid, idle_dynamic (96 s seamless, in phase), idle_hold and slam; about 1 MB per arm. Runtime: seeded RNG schedule (rules doc section 3) and a live yield solver (binary search per close pair, as in the Blender pass). Headless checks on the real arms: 0 red frames in 20 min of auto idle (seeds 7 and 1234), 3 min with every arm forced dynamic, and 8 min of auto idle with 55 random slams; 1% of frames amber. Mean sway scale 0.81–0.98. 198 tests pass. Not yet wired into the game figure. |
| 2026-12-18 | M3.3 runtime, smoother actions and yield | `src/actors/arm-idle.ts`, `src/actors/bodhi-arms.ts`, `src/actors/bodhi-arm-rig.ts`, `src/actors/hand-capsules.ts`, `src/debug/bodhi-clips.ts`, `public/models/bodhi_arm_0..4_rig.glb`, `docs/arm_motion_rules.md` section 9 | User saw arms jerk and clip during slam extensions. Fixes: (1) Actions are choreographed: prepare 0.4 s (all arms ease to rest spread), act over the hold pose, locked; settle 1.2 s. (2) Yield is planned 1.35 s ahead (min filter plus box smoothing, as in the Blender pass), with a forward walk for the outer pairs, where easing back can close the gap. (3) Clips re-exported at 24 samples/s. (4) Planning spread over frames (1.5 ms budget). Generic actions: any non-looping clip; Actions picker, arm buttons and keys 1-5 on the dev page; clip viewer fixed. Checks: 0 red in 8 min of idle and in 41 slams over 6 min; 7 sway snaps in 8 min of idle, all on the outer pairs. 196 tests pass. |
| 2026-12-18 | M3.3 runtime, idle continues during actions | `src/actors/arm-idle.ts`, `src/actors/bodhi-arms.ts`, `tests/arm-idle.test.ts`, `docs/arm_motion_rules.md` sections 3 and 9 | User saw the other arms freeze during a slam. Now only the acting arm leaves its idle; the others keep their schedule and the planner eases them only where hands would come close. Per user, 'active' (neighbour and count rules) is reserved for dynamic idle and actions; mid may run next to anything (setting `midIsActive`). Checks: 0 red during each slam (others keep 92-96% sway), in 8 min of idle (13 snaps on outer pairs, was 7), and in 41 slams over 6 min. 197 tests pass. |
| 2026-12-18 | M3.3 whole-arm collision | `tools/blender/export_arm_clips.py` (manifest `body`), `public/models/bodhi_arm_0..4_rig.json`, `src/actors/bodhi-arm-rig.ts`, `src/debug/bodhi-clips.ts`, `docs/arm_motion_rules.md` | User saw arm 0 swing back and up through arm 3 while the hand capsules stayed apart. The check, planner and live guard now use every chain bone past 0.35 of the nexus as a capsule, as well as the hands. Checks: 0 red with arm 0 dynamic beside arm 3, all dynamic, 8 min idle and 41 slams. Arm update about 4 ms/frame in software Chrome. |
| 2026-12-18 | M3.3 capsules enclose the skin | `tools/blender/export_arm_clips.py` (radius = farthest vertex), `public/models/bodhi_arm_0..4_rig.json`, `src/actors/bodhi-arm-rig.ts`, `src/actors/bodhi-arms.ts`, `src/actors/arm-idle.ts`, `docs/arm_motion_rules.md` | User still saw arm 0 clip arm 3 at the wrist: 75th-percentile radii left 1.5-2.5 cm of skin outside each capsule. Radii now enclose the skin, margins 1.5 cm amber / 2.5 cm planned, arm bones checked from 0.6 past the nexus during actions (as in Blender). Manifest fetched with no-cache. Checks: 0 red in all runs above. |
| 2026-12-11 | M2.5 (built, captures pending) | `src/debug/tuning.ts`, `src/debug/panel.ts`, `src/debug/bindings.ts`, `src/main.ts`, `src/game/stage.ts`, `src/fx/post.ts`, `src/fx/lighting.ts`, `src/fx/eye-state.ts` (`hitAll`), `tests/tuning.test.ts`, `tests/eye-state.test.ts` | Debug menu on D (right side). Controls: eyes open (toggle), flash all eyes, eye pulse, dissolve part and amount, restore all parts, arm smoke and rim, body saturation, rim and breath, ambient, key and rim light, fog density, bloom. R resets all. Typecheck, lint and format pass; vitest run pending on PC. Captures in `docs/progress/M2.5_*.png` still to be taken: eye close, eye flash, dissolve, body and room lighting. |
| 2026-12-11 | M2.5 revision | `src/fx/eye-material.ts`, `src/fx/spectral-arm.ts`, `src/fx/arm-smoke.ts`, `src/fx/ground-fog.ts`, `src/debug/bindings.ts`, `src/game/config.ts` (`ARM_SMOKE`, `GROUND_FOG`), `tests/arm-smoke.test.ts`, `tests/ground-fog.test.ts` | Closed face eye is discarded, so nothing shows inside the hood, and eyelid edges are cut away. Arm smoke is now a particle system: launched from arm surface points along the normal, in the arm colour; the menu's Arm smoke sets the launch rate. The arm shader no longer fills with smoke, only the rim. Fog density is now a raymarched ground-fog volume (`Ground fog` in the menu). The scene's distance fog stays at its config density and is no longer on the menu. Typecheck and lint pass; vitest run pending on PC. |
| 2026-12-11 | M2.5 revision 2 | `src/fx/arm-smoke.ts`, `src/fx/ground-fog.ts`, `src/fx/body-shading.ts`, `src/debug/bindings.ts`, `src/game/figure.ts`, `src/main.ts`, tests | User review: no smoke, fog showed flickering lines, flat cap in the hood read as a spade-shaped face. Causes: quantized GLBs load positions as interleaved attributes, which the emitter skipped (0 sources), and the smoke was too dark; the fog box's bottom and sides coincided with the floor and walls (z-fighting) and its colour was near-black; `cap_opening.py` fills the head cut flat at the opening. Fixes: emitter reads interleaved attributes, glowing additive smoke sized in world units; fog rebuilt as 14 noise slices above the floor and inside the walls; body shader fades the hood interior to black behind the face eye (fitted from the geometry, tunable as Hood void, radius and depth). Asset alternative still open: move the cap down to the neck in Blender. |
| 2026-12-11 | M2.5 revision 3 | `src/fx/arm-smoke.ts`, `src/fx/ground-fog.ts`, `src/fx/post.ts`, `src/fx/body-shading.ts`, `src/debug/bindings.ts`, `src/game/config.ts` (`HOOD_VOID`), `tools/blender/hood_loops.py`, tests | Review of `docs` screenshot (15:29): smoke read as separate puffs and barely changed with the slider; fog showed horizontal bands; hood void had no width/height control and its auto-fit came out at 0. Steam: many faint gaussian particles bent by one shared flow field, growing as they rise; amount scales a 0 to 420 per second rate. Fog: replaced the slices with a post-process raymarch through the floor layer that stops at scene depth, with per-pixel jitter (no slice bands). Hood void: elliptical, with width, height, depth and lift sliders; auto-fit removed. Hood mesh fix: user deletes the cap in `assets/work/body_v3/figure_shoulders.blend` (`bodhi_body`), `hood_loops.py` reports the open loops, then a close-and-fold script follows. |
| 2026-12-11 | M2.5 revision 4 | `src/game/config.ts`, `src/fx/arm-smoke.ts`, `src/fx/ground-fog.ts`, `src/debug/panel.ts`, `src/main.ts`, `tests/arm-smoke.test.ts` | Defaults from the user's tuned screenshot (15:47): arm smoke 1, hood void 0.1 x 0.085 x 0.08 with lift -0.05, key light 0.3, rim light 0.2, ground fog 0.2 (others unchanged: saturation 0.35, body rim 0.6, breath 0.012, ambient 0.6, bloom 0.9, eye pulse 0.3, arm rim 0.9). Steam was invisible because the shader premultiplied by alpha and additive blending multiplied again (alpha squared, about 0.004). Lag (INP 230-300 ms): fog march cut from 28 steps with per-step warp and three octaves to 16 steps, two octaves, one warp per pixel and early exit; steam capped at 1000 particles, smaller end size. Debug panel now shows frame time, fps and live smoke count. Typecheck and format pass; lint timed out over the mount, run on PC. |
| 2026-12-11 | Planning (Branch) | `docs/progress/BP0.1_branch_body_audit.json`, `docs/progress/BP0.1_branch_bow_audit.json` | Added character names (§1.1) and the BP0 Branch asset track. Branch body is one 1.07M-tri merged mesh (30.5 MiB) and the bow is 152k tris; both need processing before Mixamo. Active checkpoint moved to BP0.1. |
| 2026-12-11 | BP0.2 ✅ | `assets/work/branch_body/M0.2_bake_stats.json`, `assets/work/branch_body/bodhi_body_lp.blend`, `docs/progress/branch/M0.2_lowpoly_front.png`, `docs/progress/branch/M0.2_hipoly_front.png`, `docs/progress/branch/M0.2_lowpoly_hand_closeup.png` | Body decimated from 1,070,472 to 20,000 tris (0 open edges after weld and after decimation; source had 138,968). Colour and normal bake at 4096 px (13.5 s and 9.0 s). Low-poly silhouette matches the high-poly render. Antlers, quiver arrows and hood still fused in the body mesh (BP0.3). Output names inherit `bodhi_*` from the script; the folder distinguishes them. |
| 2026-12-11 | BP0.3 ✅ | `assets/work/branch_body/BP0.3_split_stats.json`, `assets/work/branch_body/branch_parts.blend`, `docs/progress/branch/BP0.3_*.png` | Separated by glow colour (`tools/blender/separate_branch.py`): antlers 1,026 tris (two components), hip arrows 1,132 tris (one component), body 18,120 tris. 0 open edges after capping. Eye glows (small components) and quiver leather stay on the body. Dry run first, then saved. |
| 2026-12-11 | BP0.4 ✅ | `assets/work/branch_bow/M0.2_bake_stats.json`, `assets/work/branch_bow/bodhi_body_lp.blend`, `docs/progress/branch_bow/M0.2_*.png` | Bow decimated from 152,204 to 4,000 tris at 2048 px colour and normal. Source had 23,108 open edges; 0 after weld and after decimation. Bake took 2.5 s and 1.8 s. Front render reads well. Bow stays a separate asset (not part of the body). |
| 2026-12-11 | BP0.5 ✅ | `public/models/branch_body.glb` (0.59 MiB), `branch_antlers.glb` (0.40), `branch_arrows.glb` (0.40), `branch_bow.glb` (0.23), `docs/progress/branch/BP0.5_inspect_*.txt`, `assets/work/branch_export_stats.json` | Exported with `tools/blender/export_branch.py` (meshopt, webp). All four under the 5 MiB target. Triangles after compression: body 18,010, antlers 1,022, arrows 1,132, bow 3,806 (≈ 24k total; the 30k player budget leaves room). Note: `audit_glb.py` reports huge bounds for these files because it ignores normalised `i16_norm` positions (the inspect output confirms the attribute). Real extents are ≈ ±0.85 units. Tool fix pending. |
| 2026-12-12 | BP0.6 (re-rig pending) | `assets/work/branch_body/branch_parts.blend` (manual edits saved) | Quiver separated as `branch_quiver` (rigid, not skinned) after a manual cut in Blender; body hole closed with Fill Holes (Sides 0); Non Manifold on body 0/8,534. Quiver is open at the top by design. Rough arrow leftovers from the body are to be replaced (BP0.7). Mixamo needs a fresh body FBX and rig. |
| 2026-12-12 | Planning (movement) | — | Player is now third-person and moves in the arena (§4.8). Added locomotion clips and in-place export (§6.4), `ots_follow` camera state (§6.5), and M4 updated for the Branch model. Pawns now march toward the player's current position. |
| 2026-12-14 | M4.2 (built, tests and review pending) | `src/camera/ots-rig.ts`, `tests/ots-rig.test.ts`, `src/game/config.ts` (`OTS_CAMERA`), `src/debug/branch-clips.ts` (camera picker) | `OtsRig` with `ots_follow` and `ots_aim` states. Critically damped springs (`smoothDamp`) on position, look target and FOV, so transitions never overshoot. Follow sits behind and over the right shoulder; aim is closer, narrower (24 deg), and looks at the reticle point when one is given. Debug page has an orbit / ots_follow / ots_aim picker that drives the rig from the player's hips. Typecheck and lint pass. Vitest could not run in the sandbox (native binding for the Windows install), so run `npx vitest run tests/ots-rig.test.ts` locally. No visual evidence yet; the game build still uses the debug orbit until M4.3/M4.4. |
| 2026-12-14 | M4.3 (built, tests pending) | `src/ui/floating-menu.ts`, `src/ui/menu-model.ts`, `src/camera/menu-camera.ts`, `src/main.ts`, `src/game/config.ts` (`MENU_CAMERA`, `FLOATING_MENU`), `tests/menu-model.test.ts`, `tests/menu-camera.test.ts` | Floating 3D menu with Volley, Endless, Camera, Credits as canvas-textured rows that face the camera. Hover lights a row, click, Enter or arrow keys pick it. `menu_fullbody` menu camera eases to a fixed full-figure framing. The menu opens on load and hands over to the debug orbit when an option is picked. Pause position (right of the player) is set up but not driven until the game loop exists. Placed beside Bodhi for now; move it beside the Branch player once M4.1 is in the game. Typecheck and lint pass. Screenshot in the game page shows the four rows legible. Vitest could not run in the sandbox. |
| 2026-12-14 | M4.4 (partial: input, arena, locomotion, free cam built) | `src/input/controls.ts`, `src/game/arena.ts`, `src/game/player.ts`, `src/game/branch.ts`, `src/game/session.ts`, `src/camera/free-cam.ts`, `src/game/config.ts` (`ARENA`, `PLAYER_MOVE`, `FREE_CAM`), `src/main.ts`, `tests/controls.test.ts`, `tests/player.test.ts`, `tests/free-cam.test.ts` | Desktop and touch input: WASD and arrows, RMB aim with pointer lock, LMB fire (latched, not yet used), left-half stick and right-half look on touch, aim toggle for touch. Arena is 20 m square (`ARENA.halfWidth` 10). Volley and Endless load the Branch body on the arena with the OTS rig, camera-relative walk, aim slows the walk, and clips crossfade by state. Camera opens the free cam from the menu camera pose. Escape returns to the menu. Room widened to 22 m so it contains the arena. Not yet: bow, quiver and antlers in game, the Bodhi position at the far end, touch aim button UI, pause, and fire. Typecheck and lint pass; vitest not run in sandbox. Game page shows Branch on the arena. |

## 10. Decisions & Open Questions

### Resolved (2026-12-10)
- Player FX colors are green/teal; outfit muted like Bodhi's.
- Pawns: 1–3 HP by ornament tier; stagger on non-lethal hits; up to 12 active.
- Hands: 3 HP; vulnerable only after the stage's pawn threshold (3/5/7/9/11); regrow like a hydra.
- Bodhi: 5 HP; one hit per glower window opened by destroying a hand.
- A single pawn reaching the player ends the game.
- Audio comes later from the user (M8); build an audio manager with silent hooks until then.
- Hosting: standalone static site on Cloudflare Pages.
- **Names:** Bodhi = boss, Sattva = its five spectral arms, Branch = player archer (see §1.1).
- **Missed glower window** = reset: the stage's pawn count returns to 0 and the stage repeats.
- **Vulnerable hand:** a random intact hand, telegraphed by its opened, brighter eye.
- **Volley** uses tier-1 pawns only; a perfect run is exactly 55 shots.
- **Endless:** thresholds continue past 11; Bodhi revives at 0 HP and pawns go up one tier per revive.

- **Endless past cycle 3:** pawns stay at tier 3 (ornate); each further revive speeds up pawn placement instead.
- **Player movement (2026-12-12):** the player moves in a bounded arena instead of standing still. Third-person over-the-shoulder follow camera by default; holding RMB zooms into aim, where draw and fire happen. Pawns march toward the player's current position, so repositioning is a defensive tactic.

### Open
- None. Design is locked for M0–M7, with the movement update above.
| 2026-12-18 | M3.2 | Touch stutter fix: live guard leans the livelier arm away (whole arm about its sway root) instead of easing sway; pin after a hard save; planner midpoint checks; plan keep-ahead crossfade. Idle 8 min: emergencies 30 → 2, red 0; arm 0/3 and 4/1 forced 3 min: no amber. |
| 2026-12-18 | M3.2 | Slam hands from authored poses: hand_poses.blend (fist frame 10, open palm frame 20; arm 0 copied to the others, mirrored for right hands, by copy_hand_pose.py) -> export_hand_poses.py -> slam_snake.py --hand-poses. Palm laid flat at contact: tilted until palm and finger-base skin is level, set down so the deformed skin touches the ground (knuckle end 0.2-0.6 cm, was 1-4 cm); fingers turn up only if they would dip below. All five slams clear in game (red 0, emergencies 0). |
| 2026-12-18 | M3.2 | Swipe attack for the outer arms (4, 0; swipe_snake.py, 90 frames): swing back, telegraph hold, extend out and down, low whip sweep along the path from the overhead sketch (out by the side, forward and in to the front centre; arm 0 mirrored), hand trailing then snapping past the forearm, recover low and out. Hand skims 2-3 cm over the ground. Clear of body and resting arms in Blender (margin 0.03); exported as clip 'swipe' with swipe_nexus_limit (export_arm_clips.py --extra-action). In game: red 0, swiping arm's closest gap 2.5 cm. |
| 2026-12-18 | M3.2 | Swipe: removed the sharp back bend (up to 73 deg forearm, ~90 deg upper arm over 0.4 m). The forearm now arrives along the arm's own line, turning at most 28 deg off it for the whip (the wrist carries the rest); the curve leaves the nexus line after 0.05 m (was 0.4) with handles 0.35/0.5. Sharpest bend in the sweep 42 deg (slam 40-54). In game: red 0, emergencies 0. |
| 2026-12-18 | M3.2 | Swipe made fluid (106 frames): hand on a C1 Hermite curve in time (no stop-and-go at keys; strike accelerates continuously out of the coil to 5.7 m/s on the hit diagonal, recovery slower at <=3 m/s); the arm trails a lagged copy of the hand like a rope and carries a slow travelling wave (damped in the hit); fingers unfurl one after another through the backswing, flick at the end of the sweep and settle in the recovery (max 4 deg/frame, was a separate snap); knuckle lift guard off for the swipe (skim set from deformed skin; lowest skin 2.8-3.0 cm). In game: red 0. |
| 2026-12-18 | M3.2 | Swipe: removed the stutter after the hit (the hand drifted at ~0.5-1.2 m/s for 7 frames with small surges). The extra follow-through point past the band's end is gone; the hand carries speed through the band's end (tangent x2) and coasts forward and up to one stop (frame 60), then swings back. Speed after the hit falls steadily 6.1 -> 0.2 m/s over 8 frames, then rises again. |
| 2026-12-18 | M3.2 | Attacks baked at 120 keys/s (slam_snake.py, swipe_snake.py --bake-fps, default 120). The game blends each bone on its own between keys; the snake chain slides along its curve, so at 24 keys/s the blended chain left the path and the hand lurched between keys (swipe in game: hand speed swinging up to 282% frame to frame, median 8.8%; Blender video only showed the keys). Now median 1.5-3.8%, worst 20-30% for the swipe at 60/144 Hz; the slam matches its Blender motion. Export: clips record fps; retime_gltf_clips.mjs scales dense clips' times by 24/120 after export; runtime nexus curve uses the clip's fps. All checks clear (red 0, emergencies 0). |
| 2026-12-18 | M3.2 | Withdraw stutter: the arm's chain bones were connected, and connected bones ignore pose translation; the solve keys a small per-bone translation (a chord along the curve is shorter than the bone), so it was dropped, leaving a ~5 mm wobble that repeated each time the chain slid one bone length (hand speed e.g. 1.27, 1.74, 1.81, 1.73, 1.65 at 120 keys/s). slam_snake.py / swipe_snake.py now disconnect the chain (heads unchanged); keyed poses match the solve within 1 mm. All slams and swipes rebuilt; in game the withdraw rises evenly (0.16 -> 3.1 m/s); red 0. |
| 2026-12-18 | M3.2 | Slam timing made fluid, bounce reduced: hand on a C1 Hermite curve in time like the swipe (no stop-and-go at the loop's top or the turn back), with explicit velocities at the impact: it comes over the top, through a point 0.7 depths above the target (slightly out, keeping the outer arms' upper arm clear of the neighbour's hand) and drops the last two frames at an even 5.3 m/s into a dead stop. One small rebound (1-2 cm, was ~6 cm, and no second touchdown), settle, straight-up lift-off. Frame-to-frame hand speed change median 0.5-0.7% outside the impact. All five clear in Blender (margin 0.03) and in game (red 0, emergencies 0). |
| 2026-12-18 | M3.2 | Laser attack, arm 2 (first pass): hand_poses.blend frame 30 = point (arm 2). laser_snake.py builds laser_rise (arch up and over the head into the point), laser_aim (52 held poses: 13 yaws x 4 distances over the arena, finger within 1.3 deg of each target) and laser_return; all clear of the body and resting arms (margin 0.03), seams exact. Export: clips marked part of 'laser', manifest 'laser' block (fingertip, grid, game scale, centre). Runtime: ActionDriver in BodhiArmRig (composite actions); src/actors/bodhi-laser.ts (LaserDriver blends the four aim poses around the aim point; BodhiLaser: charge 3 s close tracking, recoil 1 s aim held, fire 3 s beam chasing at 3.1 m/s, hit test); src/fx/laser-fx.ts (pulsing glow and sparks, beam, impact). Dev viewer: stand-in player (WASD, keep running), fire button, arena view, time in beam. Headless: standing player in the beam 2.8 of 3 s; running player 0-0.33 s (caught at turns); arms red 0. |
| 2026-12-18 | M3.2 | Laser aim fix: the game read aim pose F at (F-1)/24 s, but the glTF exporter times Blender frame F at F/fps, so every aim showed the neighbouring grid pose (15 deg over: the finger 17-18 deg off its aim). Poses now read at (i+1)/fps; slamNexusAt reads curves one frame earlier for the same reason (all clips). Aim poses now point the finger's whole line (index knuckle to tip) at the target; distance grid 7 rows (91 poses); the beam leaves along the finger's line. In game: finger within 0.1-0.7 deg of the aim. |
| 2026-12-18 | M3.2 | Laser start as one move: the rise (30 frames, 1.25 s) sets off at once, the fingers close into the point in the first half of the arc and the hand turns toward its aim on the way; the aim poses toward the player blend in over the rise's last 0.55 s, so the finger is on target as the arc ends (68 deg off at the start, 4 deg at 1.0 s, 0.4 deg at 1.1 s). The recoil releases over 0.1 s as it fires (was a one-frame jump of 475 deg/s at the palm). |
| 2026-12-19 | M3.2 | Grab-and-throw, arms 1 and 3: hand_poses.blend frame 40 = grip (arms 1 and 3, generated). throw_snake.py bends the arm at an elbow, reaches back to the nexus, closes on the ball (frame 15), winds back and throws overhand (release frame 44), follows through and recovers; three clips per arm (yaw -40/0/40, 120 fps bake, 3.13 s), all clear of the body and the other arms at margin 0.06. Export: throw clips as parts, manifest 'throw' block (grab/release times, ball on the palm). Runtime: src/actors/bodhi-throw.ts (ThrowDriver blends the yaw clips toward the player, aim tracks until 0.25 s before release; ball forms in the palm in the arm's material, flight 0.45 s + 0.032 s/m clamped 0.6-1.6 s, arc capped below the bells at 8.3 m); src/fx/sludge-fx.ts (dark viscous splat that spreads and creeps, droplets, fades after 9 s; slows the player to 45%). Dev viewer: throw button (nearer arm), stats. Headless: standing player hit at 12-40 m; a running player dodges (missed by 0.6-1.9 units); no arm contact, no emergencies. |
| 2026-12-19 | M3.2 | Throw rework (arms 1 and 3): the hand now turns about one axis at a time, no shortest-path blends between far-apart keys (which picked their own axis and read as a twist). Draw: the hand rises palm-forward and tips back over its knuckles onto the ball behind the nexus, the arm in a round crook up and over (was a tight hairpin), like drawing from a back sheath. Throw: the wrist lays back (palm up, fingers back), the arm comes over the top, the palm faces the target at the release and the wrist snaps through (fingers forward then down); the fingers spring off the ball. Was: palm facing backward in the windup, righting itself after the release. All clips at least 0.055 from the body and the other arms; in game no emergencies, hits and dodges as before. |
| 2026-12-19 | M3.2 | Throw grab from the back: on the way down, out of sight behind the body, the hand turns over about its own fingers (palm through the outward side, so the thumb swings clear) and meets Bodhi's back at the nexus palm-first; the grab point moved in close to the back (0.22 depths behind the nexus, was 0.34) and the hand pulls straight back out before rising into the windup. The fingers close only once the hand is there. Inward throws release a little further out (clear of arm 2's sway). All clips at least 0.047 from the body and other arms; in game no emergencies. |
