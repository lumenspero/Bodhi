# Bodhi arm motion rules (M3.2)

How Bodhi's five arms move when idle, and the collision rule every arm clip must meet. Use this file
for arm state planning (M3.3, M3.4) and for checking any new combat clip (attacks, the ground slam,
recoil) before it ships.

Status: the idle levels and the slams are exported and run in Three.js with the live hand check
(2026-12-18, section 9). Not yet wired into the game figure.

## 1. Arm layout

The arms sit in a row behind the body. Left to right, as seen from the front (scene -x to +x):

| Position | 0 | 1 | 2 (centre) | 3 | 4 |
|---|---|---|---|---|---|
| Arm index | 4 | 1 | 2 | 3 | 0 |

**Neighbours** are arms next to each other in this row: 4–1, 1–2, 2–3, 3–0. The two ends (4 and 0)
have one neighbour each. Arm indices are the mesh and rig names (`bodhi_arm_k`, `Armature k`), not
the positions. All tools use `ARM_ORDER = [4, 1, 2, 3, 0]`.

Each rig: a 10-bone spine chain from the root (`Bone`) to `palm`, then five finger chains of three
bones under `palm`. Fingers are tagged `f0`–`f4` across the palm (`f0` at the thumb end) and joints
`_0`–`_2` from knuckle to tip, for example `f3_1`. The tags come from the bone layout, not the bone
names, which differ per arm.

## 2. Activity levels

Every arm is always in exactly one of three activity levels. One clip per level exists per arm.

| Level | Sway at the spine tip | Speed (one wave) | Fingers |
|---|---|---|---|
| **Passive** | 6–8° side, 1–3° to-and-fro | 2–4 waves per 90 s loop | slow independent taps (14°), light skitter (2.5°) |
| **Mid** | 55% of the arm's dynamic sway | 288 frames (12 s) | wave pinky to thumb (12°), skitter 4.5° |
| **Dynamic** | the arm's full pattern, below | 192 frames (8 s) | wave pinky to thumb (22°), skitter 7° |

Dynamic pattern per arm (degrees at the tip):

| Arm | Side sway | To-and-fro | Wave direction |
|---|---|---|---|
| 4 | 18 | 0 | down the arm |
| 1 | 14 | 8 | down the arm |
| 2 | 8 | 16 | up the arm |
| 3 | 12 | 12 | down the arm |
| 0 | 20 | 6 | up the arm |

Shared motion details:

- **Spine.** A wave travels along the spine. The tip moves most and the root least (reach 0.3 at the
  root to 1.0 at the tip), so the arm trails like a tentacle. Side and to-and-fro use sin and cos of
  the same phase, so the tip traces an ellipse.
- **Skitter.** Each finger taps on its own rhythm (one tap every 48–96 frames). The rhythm is the same
  in all three levels; only the depth changes, so moving between levels never jumps to a new rhythm.
- **Blending.** An active window eases in and out with weight `sin²(π t)`. Every window starts and ends
  on the passive pose, so there are no pops.
- **Rest spread.** At rest each arm turns outward from the centre by 6° per position (arms 1 and 3 by
  6°, arms 4 and 0 by 12°, arm 2 not at all), so the gap between each pair of neighbours grows by the
  same amount. The axis is chosen per arm as the one that moves the palm sideways most.

Axes are set in the scripts: side sway on Z, to-and-fro and finger curl on X. These are best guesses
that look right in the viewport. A change of rig orientation needs them rechecked.

## 3. Scheduling rules

The schedule says which arm is in which level at each frame. It is data (`idle_schedule.json`), so
attack clips can use the same format later.

1. **Independent timers.** Each arm runs its own timer, alternating passive gaps (60–240 frames) and
   active windows (dynamic 192–336 frames, mid 144–240 frames, about half of each). Windows of
   different arms do not line up.
2. **No active neighbours.** Two neighbouring arms are never active at the same time. An arm never
   overlaps itself. *Runtime (2026-12-18, user request):* "active" means dynamic idle or an action
   (attack); mid is ordinary idle and may run next to anything (`IDLE_TIMING.midIsActive = false`). The
   baked Blender loop below still treats mid as active.
3. **At most three active.** Non-neighbours may be active together. With five arms in a row, the
   most this allows is three (positions 0, 2 and 4).
4. **Clashing windows slide.** A window that would break rule 2 starts later, after the clash ends.
   If it then runs past the loop end it is dropped.
5. **Deterministic.** The schedule comes from a fixed seed (7), so the loop is the same every build.

The current loop: 2160 frames (90 s at 24 fps), 19 active windows (7 dynamic, 12 mid), two or more arms
active on 67% of frames, at most three at once.

Rule 2 limits timing, but it does not stop all contact. Even passive neighbours can touch, and an
active arm can reach into a passive neighbour's space. Section 4 covers the rest.

## 4. Collision requirement

**Requirement: no hand of one arm may touch the hand of another arm, on any frame, in any clip
combination.** Every red frame counts as a real hit. This applies to idle clips and to every
future combat clip.

### How it is measured

- Each hand bone (palm and 15 finger bones) is a capsule: a segment along the bone with a radius from
  the mesh vertices weighted to it (75th percentile of their distance to the bone).
- Every frame, each hand's capsules are measured against every capsule on the other four hands.
- **Red:** capsules overlap (gap < 0). **Amber:** gap below 0.03 scene units. **Green:** everything
  else.
- Body contact and arm-to-arm contact away from the hands are checked separately by the mesh sweep
  in `combine_idle_check.py`. Its body inside test is not yet reliable (body normals about 60%
  outward), so treat its body numbers as rough.

### How hits are cleared (yield)

`avoid_collisions.py` resolves every hit closer than 0.01:

- **Who yields:** the more active arm (dynamic over mid over passive). If both are at the same level,
  both yield.
- **How:** the yielding arm's spine sway is scaled toward its rest-spread pose by a factor between 0
  and 1, found by binary search, just far enough to clear. Fingers are not changed.
- **Smoothing:** the factor is smoothed with a min filter then a box average of the same width
  (±12 frames). The result is never above what any frame needed, so smoothing cannot bring a hit back.
  The loop wraps, so the start and end join.
- **Result:** the scale factor per arm per frame is written to `idle_yield.json` for the runtime.

Current result: 0 red frames left after one round, and no rest-pose contact. Arm 2 yields least
(lowest scale 0.75, mean 0.99). The other four arms each reach a scale of 0 (sway fully held at rest)
on 63–90 frames. Their mean scale is 0.85–0.88.

### For new combat clips

Every new clip (attack, ground slam, recoil, regenerate) must:

1. Use the schedule format: a segment with `arm`, `start`, `length` and `clip`.
2. Pass the finger capsule check with no red frames against the other arms, in the combinations the
   state machine allows.
3. State which arms may share frames with it. A slam that sweeps across the row may need its
   neighbours held passive or out of the way, not just rule 2.
4. Say whether it may yield. An attack that must land should not be scaled by the yield pass.
   Instead, its neighbours yield, or the state machine holds them. This needs a "may not yield" flag
   in the schedule, not built yet.
5. Be checked in the combined scene, with the coloured capsules and markers, before export.

## 5. Implications for state planning (M3.3, M3.4)

- Map M3.4 states onto the three levels. A likely mapping is IDLE = passive or mid, SUMMONING and
  attack telegraphs = dynamic. Shield, hurt and regenerate need their own clips under section 4.
- The **telegraph** is a schedule property: an attack is visible in advance because its arm's window
  is scheduled, and its neighbours are held passive. The player can read the threat from which arms
  are moving.
- The **runtime must apply the same rules**: no active neighbours, at most three active, and the
  yield scale for any pair that comes close. Clips baked in Blender only cover the combinations
  checked there. Random combinations at runtime need a live check, so M3.3 should port the capsule
  test and the yield scale.
- Destroyed or regenerating arms free their neighbours: rule 2 only applies between arms that exist.

## 6. Tools and files

| What | Where |
|---|---|
| Build the schedule | `tools/blender/idle_schedule.py` → `assets/work/anim/idle_schedule.json` |
| Build one arm's loop | `tools/blender/idle_arm.py` → `assets/work/anim/bodhi_arm_k_loop.blend`, `docs/progress/M3.2_loop_k.json` |
| Combine and check | `tools/blender/combine_idle_check.py` → `bodhi_loop_combined.blend` (capsules, markers), `docs/progress/M3.2_loop_collisions.json`, `M3.2_loop_collisions_fingers.csv` |
| Clear hits | `tools/blender/avoid_collisions.py` → `bodhi_loop_avoid.blend`, `assets/work/anim/idle_yield.json`, `docs/progress/M3.2_loop_avoid.json` |

Inputs: the arm rigs in `assets/work/rig/arms/` (`bodhi_arm_k_parented.blend`; arm 0 is
`bodhi_arm_0.blend`) and the armless body (`bodhi_body` in `assets/work/bodhi_parts.blend`). Do not use
`bodhi_body_lp.blend` for checks: its meshes already contain static arms.

Rebuild order, from the repo root:

```
python tools/blender/idle_schedule.py --out assets/work/anim/idle_schedule.json
blender -b assets/work/rig/arms/bodhi_arm_K_parented.blend -P tools/blender/idle_arm.py -- --rig "Armature K" --arm K --schedule assets/work/anim/idle_schedule.json --out assets/work/anim/bodhi_arm_K_loop.blend --report docs/progress/M3.2_loop_K.json
blender -b --factory-startup -P tools/blender/combine_idle_check.py -- --anim-dir assets/work/anim --suffix loop --frames 2160 --skip-mesh --out assets/work/anim/bodhi_loop_combined.blend --report docs/progress/M3.2_loop_collisions.json
blender -b assets/work/anim/bodhi_loop_combined.blend -P tools/blender/avoid_collisions.py -- --schedule assets/work/anim/idle_schedule.json --loop-reports docs/progress --out assets/work/anim/bodhi_loop_avoid.blend --yield-out assets/work/anim/idle_yield.json --report docs/progress/M3.2_loop_avoid.json
```

Run the second line once per arm (K = 0 to 4; for arm 0 use `bodhi_arm_0.blend`). Any change to the
schedule or the clips needs every later step rerun.

## 7. Open items

- **Held arms:** four arms reach a yield scale of 0 on 63–90 frames, with their sway held at rest. If
  that reads as freezing, widen the rest spread (`--spread-deg`) or lower the passive and mid sway
  next to active arms.
- **Thumb end:** not confirmed per arm. The wave and the `f0` tag assume the thumb is at the first
  end. Flip with `--thumb-end last` where wrong.
- **Body check:** the body inside test needs a method that does not depend on normals.
- **Export:** done (section 9). The baked 90 s Blender loop is no longer used at runtime: the runtime
  schedules the levels itself.
- **Ground slam:** the spawn-by-slam clip (arch back, slam the palm in front of the figure) is not
  started. It must meet section 4.

## 8. Long arms and the nexus rule (M3.2, ground slam)

The slam needs each arm to reach up to 2 Bodhi depths in front of the figure. The arms do not
stretch: each arm has extra length behind it, and the slam feeds that length out of the nexus like
a snake through a pipe. Every segment keeps its length.

**Nexus rule: no part of an arm may be visible until it has passed the nexus point on Bodhi's back,
wherever its hidden length is routed.** Hiding inside the body or below the floor is not relied on.

How each long arm is built (`tools/blender/build_long_arm.py`):

- **Cut.** The original arm is cut past both its black (hoodie-coloured) top and its upper-arm bulge,
  where its width has settled. Arm 2 is cut further along (0.54) because its forearm is thicker.
- **Extension.** One seamless tube continues the arm back through the nexus, into the torso, down
  through the seat and into the ground. Its shape and lighting detail continue the arm's own surface,
  held at one shared radius (0.069). Its colour comes from a baked tile of the arm's red skin.
- **Shared topology.** Every extension has 40 points around, 90 rings and 26 bones (E00 deepest to E25
  beside the arm). Only the original arm past the cut differs between arms.
- **Rest path.** The path leaves the cut along the arm and is smoothed for even curvature. Tightest bends:
  arm 0 0.118, arm 1 0.180, arm 2 0.200, arm 3 0.123, arm 4 0.093.
- **Rig.** The old upper-arm bones before the cut are removed; the extension bones join the bone the cut
  falls in. The idle loops must be rebuilt on these rigs.

How the nexus rule is enforced:

- Each vertex has an `arm_s` attribute: its distance along the arm's path, measured back from the cut
  (0 at the cut, negative toward the hand).
- Each rig has a `nexus_limit` property: the path distance of the nexus (0.40 to 0.61 by arm).
- A vertex is drawn only while `arm_s < nexus_limit`. When the slam feeds the arm out by `f`, the limit
  becomes `nexus_limit + f`, so length appears only as it passes the nexus.
- In Blender, both arm materials clip on this, driven by the rig property. **In Three.js (M3.3) the arm
  shader must do the same:** a per-arm uniform for the limit, compared against `arm_s`, with discard.
  The glTF export must carry `arm_s` as a vertex attribute.

Files: `assets/work/rig/long/bodhi_arm_k_long.blend`, `assets/work/textures/ext/bodhi_arm_k_ext_*.png`,
`docs/progress/M3.2_long_arm_k.json`.

## 9. Runtime (M3.3): export, schedule, live yield

The runtime does not play the baked 90 s loop. Each arm ships its levels as separate clips, and the
runtime applies sections 3 and 4 live, with its own RNG.

### Export (`tools/blender/export_arm_clips.py`)

One GLB per arm, `public/models/bodhi_arm_k_rig.glb`, from its slam blend, with a manifest beside it
(`bodhi_arm_k_rig.json`):

| Clip | What |
|---|---|
| `idle_passive`, `idle_mid`, `idle_dynamic` | One level each at full weight, from `idle_arm.py`'s own functions. All 2304 frames (96 s), so all three loop seamlessly and stay in phase: the dynamic wave (192) and the mid wave (288) divide it, and the passive sway and finger taps are periodic over it. The skitter rhythm is the same in all three. |
| `idle_hold` | The rest-spread pose: what the yield scales the sway toward. |
| `slam` | The ground slam (`slam_snake.py`), 104 frames. |

The manifest holds what glTF cannot: the nexus limit and its per-frame curve during the slam, the sway
bones, and the hand bones with their tags, lengths and capsule radii (measured as in section 4). The mesh
carries `arm_s` as the glTF attribute `_ARM_S`. Sampling is 24 per second. Textures are WebP at 2048,
meshes meshopt-compressed.

### Schedule (`src/actors/arm-idle.ts`, `IdleScheduler`)

Section 3 in real time, with a seed:

- Every arm always plays passive. A window blends mid or dynamic in with weight sin²(πt), so it starts
  and ends on passive.
- Each arm alternates a passive gap (2.5–10 s) and a window (mid 6–10 s, dynamic 8–14 s, half each).
- A window starts only if no neighbour is active and fewer than three arms are. Otherwise it retries every
  0.25 s, so clashing windows slide later.
- Windows are decided 1.5 s before they start, and count as active from then, so the yield planner sees
  them coming.
- The order arms are offered a start is shuffled each frame, so no arm always wins a tie.
- Debug: a level can be forced per arm; forcing ignores the rules on purpose.

### Live hand check and yield (`YieldPlanner`, `src/actors/bodhi-arms.ts`)

**Capsules enclose the skin (2026-12-18).** Runtime capsule radii are the farthest vertex weighted to each
bone, not the 75th percentile used in Blender. At the 75th percentile the skin reaches 1.5 to 2.5 cm past
the capsule on each side, so two meshes could visibly touch while their capsules were still apart. The
user saw that at arm 0's wrist. With enclosing capsules a positive gap means air between the meshes, so
the margins are smaller: amber below 1.5 cm, and the planner keeps 2.5 cm. During an action, arm bones are
checked from 0.6 past the nexus, as the slam was in Blender; otherwise from 0.35.

**Whole arms (2026-12-18).** The check covers each arm's chain, not just its hand. Every bone from the
root to the palm is a capsule, its radius measured like the hand capsules, and the manifest gives its
distance along the arm (`s_head`, fitted from the extension's `arm_s`). A bone counts once its head is
0.35 past the current nexus limit (`BODY_CHECK_FROM_NEXUS`). All five arms leave the same point on
Bodhi's back, so they always touch right there. At 0.35 the closest neighbouring pair is 7.5 cm apart at
rest; at 0.3 arms 0 and 3 are only 3 cm apart. Because the limit moves with a slam's feed, the fed-out
length joins the check as it appears. The capsule overlay on the dev page shows the arm capsules in blue.

Section 4, live, done the way the Blender pass did it: by looking ahead. The clips are deterministic and
windows are decided 1.5 s before they start, so the poses over the next 1.35 s are known.

- **Plan.** Every 0.15 s the planner samples the coming poses. At each sample, a pair of hands closer than
  margin + buffer (0.015 + 0.01) is cleared by the livelier arm keeping as much sway as stays clear. The
  other arm steps in only if that is not enough. On a tie both ease back together. A locked arm (an
  action) never moves. The result is smoothed over time with a min filter, then a box average of the same
  width (0.3 s), so arms ease off before hands get close.
- **Continuity.** The gap is not always monotonic in the sway scale. An outer arm can be clear when held
  and when free, but touching in between. So the plan is walked forward from the live scales: an arm
  moves toward its target only as far as the hands stay clear, and crosses a touching band only once it
  has gone.
- **Follow.** The live scale follows the plan at most 4 per second down and 2 up. Getting sway back is
  also low-passed (0.15 s), so successive plans do not make it chase back and forth. A step that would
  bring a hand closer to a near neighbour is not taken.
- **Live check.** Between samples, if two hands would touch, the livelier arm takes the nearest clear
  scale in either direction and the plan is redone. If a pair would touch even with both arms held (the
  fingers alone), the livelier arm's window is cut so it calms first.
- **Cost.** A plan is about 200 arm poses. It is built in slices of at most 1.5 ms per frame, in absolute
  time, and committed when done, so no frame pays for a whole plan.

### Slam and other actions

An action is any clip the manifest marks as not looping (`"loop": false`). The runtime finds them itself,
so a new attack only needs exporting. Start one with `BodhiArms.play(arm, name)`. If the manifest has a
`<clip>_nexus_limit` curve, the arm feeds out of the nexus by it.

One action at a time. Only the acting arm leaves its idle; the other arms keep idling the whole time,
and the planner, which knows the action's motion ahead, eases their sway only where their hands would
come close:

1. **Prepare (0.4 s).** The acting arm eases its sway to the rest-spread pose, the pose the action
   starts from. Its neighbours drop any dynamic window (0.6 s fade) but keep their passive or mid idle.
2. **Act.** The action plays over the rest-spread pose (the `idle_hold` clip as its base), locked from
   the start. It counts as active, so its neighbours cannot go dynamic. Every other arm follows its own
   schedule.
3. **Settle (1.2 s).** The acting arm returns to its idle from the rest-spread pose, and its schedule
   resumes.

The acting arm's idle crossfades to and from the rest-spread pose (the `idle_hold` clip) over the
prepare and settle times, fingers included, so the fingers ease back into their tapping instead of
jumping when the action ends (at most about 1 degree per frame).

The nexus limit follows the action's curve, so the arm appears only as it leaves the nexus. The arm
shader and its shadow both discard past the limit.

Clips are sampled at 24 per second. Fast motions like the slam looked steppy at 12.

### Checked (headless, on the exported arms, 2026-12-18)

| Run | Red frames | Notes |
|---|---|---|
| Auto idle, seeds 1234 and 7, 4 min each | 0 | Amber on about 1.6% of frames. 13 sway snaps (a change over 0.07 in one frame) in 8 min, all on the outer pairs (4/1, 0/3); 7 with mid counted as active. Mean sway scale 0.88. |
| Whole-arm check: arm 0 forced dynamic beside arm 3 mid (the reported clip), 3 min; both dynamic, 3 min; all dynamic, 3 min | 0 | Idle 8 min: 6 snaps, 17 reversals, mean sway 0.85. 41 slams in 6 min: 0 red. |
| Enclosing capsules, margin 1.5 cm: arm 0 dynamic beside arm 3 mid, 3 min; all dynamic, 3 min; 41 slams in 6 min; each slam | 0 | Idle 8 min: 9 snaps, mean sway 0.83. Others keep about 90% of their sway during a slam. |
| Each arm slams after 4 s of auto idle, the other arms idling | 0 | Others keep 92–96% of their sway (passive, mid and non-neighbour dynamic); live check never fires. |
| Auto idle, seed 99, 6 min, an action every 6–12 s (41 slams) | 0 | Live check stepped in 14 times. |

The outer pairs are only 8 cm apart at rest, so they still need an occasional quick correction in idle.
A wider rest spread does not help: at 9 degrees per position the outer hands end up closer (6–7 cm),
because the spread also swings them forward. Giving them more room means re-authoring those arms' rest
pose or reducing their sway.

Arm update cost, measured in headless Chrome with a software renderer: median 3 ms a frame, worst
10 ms. A real GPU browser should be several times faster.

### Dev page

`/bodhi-clips.html` in dev. It has:

- the auto RNG idle, or every arm forced to one level, or a level forced per arm;
- an Actions picker (every clip the export marks as not looping: the slam now, attacks as they are
  added) and one button per arm that plays it; keys 1-5 do the same for the arms left to right;
- a clip viewer for any arm's clips on their own;
- live capsules coloured by band, hit counters and a log;
- a 60 s timeline of each arm's level, yield and hits.

`window.__bodhi.simulate(seconds)` steps it without rendering, for long checks.

### 9.x Live guard: lean away (2026-12-18)

Between plan samples, fast finger motion can bring two hands within the amber band. Easing the sway back
does not reliably open the gap (the gap is not monotonic in sway), which caused the touch-stutter-dart seen
on arms 0 and 4. The guard now *leans* the livelier unlocked arm of a close pair away instead: the whole arm
tilts about its sway root, around the axis that turns its root-to-palm line away from the other palm.
Tilting away always opens the gap, so it is smooth (`LEAN` in `bodhi-arms.ts`: up to 15°, 50°/s when
touching or 25°/s approaching, relaxing at 8°/s). Only if arms still touch after leaning does the guard take
the nearest clear sway, and then it pins that arm there until a fresh plan takes over, so the old plan cannot
pull it back. The planner also checks halfway between samples wherever a pair is within 5 cm.
