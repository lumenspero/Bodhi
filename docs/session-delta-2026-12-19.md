# Session delta: performance, bells, firing, backdrop, Bodhi gaze

Covers this chat only, from the performance triage to the face-eye clipping fix. Work dates are Dec 15, 2026 (user's local time); this file was written Dec 19.

## Done and confirmed by the user

**Performance**
- 100% render scale gave 15 fps and 50% gave 51 fps while aiming, so the GPU is the limit. Pixel ratio caps: high 1.5, medium 1.25, low 1. The dynamic-resolution floor is 0.5. The composer uses 4x MSAA. Auto resolution gives about 50 fps.
- Black flash on auto resolution: the resize cleared the canvas after the frame was drawn. The scale change is now deferred to the start of the next frame (`pendingScale` in `main.ts`). `DynamicResolution` has a raise backoff so it stops hunting. Confirmed gone.
- Debug performance switches: texture filtering (1/2/4/8/16x), antialiasing samples, ground fog on/off, a worst-frame readout. Default anisotropy is 4 (`SCAN_ANISOTROPY`). Filtering level did not change the frame rate, so texture bandwidth is not the limit.

**Dragon bells**
- Two bells (`public/models/dragon_bell.glb`, decimated to 55,304 triangles / 3.6 MiB with `tools/blender/decimate_entrance.py`, now generic). They hang at x +/-6, z 0, 6 m tall, bottom at 9 m, on a 3 m chain from y 18.
- Arrows hit them (swept segment vs cylinder) and start a damped pendulum. The push eases in over 0.12 s. The shiver wobble was removed because it aliased at 20 to 30 fps. Bells advance by real frame time.
- Audio hook: `src/audio/bell-sound.ts`, `playBellRing` is a no-op with a TODO, wired via `bells.onRing`. Debug items: "Ring bell 1/2".

**Firing and bow handling**
- Shooting while strafing: draw and release play on the upper body only (`playUpperOnce`); legs stay on the aim-walk clips; movement uses aim speed.
- Bow stow: stows after `BOW.stowAfterSeconds` (3 s) without aiming or firing, regardless of movement. Draws only on aim or fire with arrows.
- Aim correction also runs during the last 45% of `nock_draw` (`DRAW_FIX_FROM` 0.55, `AIM_FIX_RATE_DRAW` 9), so hip fire while strafing lands on the reticle.
- Consecutive shots: queued shots chain out of the release at `SHOT.chainFrom` 0.45 (`chainFade` 0.1, `recoverFade` 0.15). Hip-fire draw plays at `SHOT.drawSpeed` 1.5x.

**Metal backdrop**
- Source `to_delete/metal backdrop.glb`, decimated to `public/models/metal_backdrop.glb` (96,742 triangles, 4.91 MiB, textures 2048).
- Pegs (bottom 0.2064 of 1.9025) sink under the floor so the main section is flush. `BACKDROP.height` 13.7 puts the arch's inner edge at Bodhi's top hand tip (10 m). Fog off for it, flush on the back wall at x 0.

## Bodhi gaze (built this session)

New `src/fx/gaze.ts` (`BodhiGaze`) plus `tests/gaze.test.ts` (13 tests; pass in my stand-in harness, user to run `npx vitest run`).
- Head turns toward the player (Branch's head in play/paused, the camera otherwise), limited to `GAZE.yawLimitDeg` 75 of neck twist, 28 up, 18 down. The face eye leads and the head follows (`headRate` 2.6, `eyeRate` 11).
- The twist is a vertex deformer in `body-shading.ts` (`headTurn`, about a pivot, across a neck band). The hood void is now computed in world space and updated each frame. The old void was wrong once the figure was scaled and moved.
- Hand eyes stay on the palms; only the pupil moves (`uLook` in `eye-material.ts`, `GAZE.pupilShift` 0.5).
- Debug items: "Bodhi follows the player" and "Neck twist limit (deg)".

**Fixes after user feedback**
1. Shoulders twisted with the hood: neck band moved to start at 0.30 (`neckLow`), pivot y 0.3.
2. Face eye cut by a dark band when twisted. I measured the hood mesh behind the eye: it is a bowl, falling away below and rising to the brow above and to the sides, so a round slide pushed the flat eye through cloth. Replaced `socketRadius` with an elliptical travel: `socketDrop` 0.01, `socketAcross` 0.025, `socketUp` 0.008, `socketDown` 0.03.
3. Same cut still showed (user, Dec 15). Cause: the twist ramp (0.30 to 0.46) overlapped the eye's lower half (about 0.44 to 0.51), so half-turned cloth swung in front of a fully turned eye. `neckHigh` is now 0.40. **Not yet confirmed by the user.**

## Other changes
- `tests/quality.test.ts` expects the high-tier cap 1.5 (user ran it, passes).
- `tests/bell.test.ts` ring assertion changed to `toBeGreaterThan(0.9)` after the 0.1 s update. Not yet confirmed in the user's vitest.
- `tests/backdrop.test.ts`, `tests/dynamic-resolution.test.ts` added or updated.

## Open items
- Confirm the face eye is solid when twisted with `neckHigh` 0.40. If it still splits: try `neckHigh` 0.42 for pinching, otherwise add a depth bias or push for the face eye with debug sliders (needs a screenshot with the head turned).
- Run `npx vitest run` (gaze, bell, backdrop tests).
- Performance triage never reported: antialiasing 0 and fog off results.
- Bow stow currently triggers after 3 s regardless of movement; the user did not comment.
- Bell sound file (hook is ready); real credits text (placeholder in `session.ts`); finish the last part of M5; update `implementation_plan.md` (4.2, 6.4, M4/M5 rows, arena layout); optional shared module for duplicated bow/quiver logic in `branch-clips.ts` and `branch-kit.ts`.
- Not built: arrows pass through the floor, walls and Bodhi (only bells stop them; Bodhi hits are M5.3). Bodhi's shadow ignores the head twist.

## Notes for next session
- Repo access: `device_bash` at `$HOME/mnt/Bodhi`; run `tsc` and `eslint` in separate calls. Blender runs only on the user's PC. The user does the Mixamo and Fab downloads.
- I cannot see the game (browser access declined twice); the user checks and reports.
- Do not commit unless asked. Avoid npm/npx installs (one was blocked by the safety check).
