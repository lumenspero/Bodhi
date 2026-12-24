# M6 session delta: pawns

Date: 2026-12-20. Scope: M6 pawns only (plan §6.3, M6.1 to M6.3).

## Status

| Item | State |
|---|---|
| Pawn models, decimated and cleaned | Done. 20k tris each, 2.75 m tall, base at y=0. |
| Pawn textures and variants | Done. marble_rock_02 on all three, four seeded variants per pawn. |
| Pawn GLBs in the game | Done. `public/models/pawn_1.glb`, `pawn_2.glb`, `pawn_3.glb`. |
| Walk (tip, turn, set down) | Done. User approved. |
| Pawn-to-pawn collision | Done. Base radius 0.7 m. User approved. |
| Eye as an orb | Done. Radius 0.15 m, placed by hand. User approved. |
| Pawn 3 fingers: removal and re-rig | Not started. Which finger is extra is not confirmed. |
| Gaze toward the player | Not started. |
| Death dissolve shader | Not wired. Placeholder opacity fade only. |
| Ornament tiers | Not started. |

## What changed this session

**Models.** Each pawn was decimated to a 20k tri target. The earlier 40k files were not the target. Pawn 1 and pawn 2 collars were rebuilt with a profile fit. The pawn 2 logo sliver was patched by reference to the surrounding profile. Texture UVs were remade with Smart UV (66°, 0.01 margin).

**Variants.** `variant.py` applies a seeded texture offset, rotation and slight tint. Workbench does not show the node graph, so checks used Cycles renders.

**Pawn clips scene (`/pawn-clips.html`).** A debug scene with a spawn panel (design 1/2/3, count 1/3/6, HP 1/2/3), the green player capsule (WASD or arrows, Shift to run) and click-to-hit (stagger, then death). Auto-spawn runs every 2.5 s.

**Walk.** `src/actors/pawn-march.ts` (`PawnMarch`). Each step tips onto one base edge, turns about that grounded edge so the far side swings forward, and sets down on the other edge. Step length 0.8 s (`PAWN_MARCH.stepSeconds`).

**Collision.** `resolvePawnCollisions(pawns, passes = 3)` pushes overlapping pawns apart. The radius is `PAWN_MARCH.bodyRadius`, now 0.7 m. The measured base radii are 0.65, 0.70 and 0.68 m. The old 0.6 m value let pawns overlap by about 15 cm.

**Eye.** A full sphere, `PAWN_EYE_SIZE.radius` 0.15 m (0.3 m across), built with Bodhi's eye shader. `eye-material.ts` has a new `uOrb` flag, which is 0 for Bodhi and 1 for pawns. With it on, the front half shows the flame and slit pupil, and the sides darken so it reads as a ball. Positions were set by hand in `assets/work/pawns/orb/pawn_N_orb.blend` and copied to `PAWN_EYE`:

| Pawn | x | y | z |
|---|---|---|---|
| 1 | 0.063 | 2.303 | 0.002 |
| 2 | −0.022 | 2.545 | −0.001 |
| 3 | 0.000 | 2.360 | −0.005 |

## Files

Game code (PC):
- `src/actors/pawn-march.ts`
- `src/debug/pawn-clips.ts`
- `src/fx/eye-material.ts` (adds `uOrb`; Bodhi unaffected)
- `src/game/config.ts` (`PAWN_MARCH`, `PAWN_EYE_SIZE`, `PAWN_EYE`)
- `tests/pawn-march.test.ts`
- `pawn-clips.html`
- `public/models/pawn_{1,2,3}.glb`

Work files (PC, `assets\work\pawns\`):
- `1_sweeping_palm.collar_20k.blend`, `2_open_palm.collar_v3_20k.blend`
- `textures\variants\p{n}_r2_v{1-4}_20k.blend`
- `orb\pawn_{1,2,3}_orb.blend` (orb placement reference)

Docs (PC, `docs\progress\`): M6.1 texture matrix, variant and collar sheets, `M6.1_pawn_orb_placed.png`.

## Verification

- PC typecheck (`tsc --noEmit`) passes.
- `tests/pawn-march.test.ts`: 12 of 12 pass. These were run in the sandbox because Vitest's Windows native binding fails on the PC.
- Not run: lint, `npm run build`, and the in-browser check of `pawn-clips` for the eye and collision.

## Open items

1. Pawn 3: confirm the extra finger, remove it, and re-rig and pose the remaining fingers.
2. Eye gaze toward the player (`GAZE` config exists for Bodhi; pawns do not use it).
3. Wire the death dissolve to `dissolve.ts`, replacing the placeholder fade.
4. Ornament tiers.
5. Pawn 1 faint dot on the collar (cosmetic).
6. Run lint and build on the PC, and check `pawn-clips` in the browser.

## Decisions to keep

- Pawns are 2.75 m tall. This replaces the older "about player height" note in plan §6.3.
- Pawns collide with each other only. Pawns stop at `reachRadius` 0.9 m from the player and do not collide with the player capsule.
- Bodhi's eye shader is shared. Pawn eyes use the `uOrb` flag, so Bodhi's flat look is unchanged.
