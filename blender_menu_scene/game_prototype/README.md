# Watercolour prototype

A playable copy of Bodhi (built from commit f41321b) in which wet red watercolour bleeds off the arms
as they move, behind them, in place of the smoke. The arms, his body and the rest of the scene look as they do in the
game. It is separate from the real game: nothing in `src/` or `public/` was changed.

## Play it

From the repo folder:

    npx vite preview --outDir blender_menu_scene/game_prototype/dist --port 4180

Open http://localhost:4180. The sliders are on the left:

- **Slam** and **Swipe** set off a move, so a change can be judged at once.
- Hover over a slider's name to see what it does. Settings are kept in the browser.
- **Copy settings** puts the numbers on the clipboard; **Reset** goes back to the defaults.
- **T** hides or shows the sliders. **V** compares with the original smoke.

## In the game

Applied to the game on 2026-12-23 (`src/fx/spectral-trail.ts`), without the sliders and the smoke comparison.
`watercolour_arms.patch` is kept for reference only: do not apply it again.

The settings are `SPECTRAL_TRAIL` in `src/game/config.ts`.
