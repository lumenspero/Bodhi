# Bodhi menu scene for Blender shader tests

A standalone copy of what the opening menu camera sees. The game does not read this folder, and nothing here reads the game. Made for Blender 5.3 from commit `12bbb2f` plus the lighter `metal_backdrop.glb` of 2026-12-21.

- **`menu_scene_clean.blend`**: start here. Plain Principled materials with each object's own textures, no fog, glow or post effects.
- **`watercolor/`**: five looks, one file each. Washes are on the models; bleeding, paper and the spectral outline are in the compositor. Files 4 and 5 have the spectral outline. Same slider panel as the hatching files. Rebuilt by `scripts/build_watercolor.py`.
- **`paint_system/`**: the scene set up in layers for the free Paint System add-on, starting from generated brush strokes in `textures/paint/`. `scripts/build_paint_system.py` rebuilds it and **erases anything painted since**.
- **`hatching/`**: nine pen styles, one file each, opening ready to view. `reference/hatch_styles_colour.png` shows them as they open; `hatch_styles_paper.png` shows them with Paper White at 1 and Outline at 0.6. The sliders are in the Properties editor, Scene tab, Custom Properties. The stroke textures are in `textures/hatch/`. Rebuilt by `scripts/build_hatch_styles.py`, which overwrites the nine files.
- **`menu_scene_crosshatch_sliders.blend`**: the clean scene with crosshatched shadows. The controls are sliders in the Properties editor, Scene tab, Custom Properties. `reference/crosshatch_looks.png` shows four settings. Rebuilt by `scripts/build_crosshatch.py`, which overwrites it.
- **`menu_scene_game_look.blend`**: the game's current shaders rebuilt as nodes, to compare against or borrow from.

Press Numpad 0 for the menu camera and set the viewport to Rendered. Save experiments under a new file name: the build script overwrites the other two.

## Folders

- `models/`: the body, five arms and backdrop, with meshopt compression removed
- `textures/`: the room's 1k scans, and the game's noise texture as a PNG
- `data/scene_data.json`: placements, camera, lights and shader values read from the running game
- `shaders_reference/`: the original shader sources, saved as `.txt` so lint and type checks skip them
- `reference/`: frame 1 from the game (before the lighter backdrop) and from both Blender files
- `scripts/`: rebuilds both files

## Good to know

- Both files use the game's camera and lights. The clean file adds 2 stops of exposure (Render > Color Management), because the lights are dim on their own.
- The arms play `idle_passive`, a 96 s loop at 24 fps. `idle_mid` and `idle_dynamic` are in the file as actions; attack clips are only in the GLBs.
- In the clean file the spare arm length inside Bodhi's back is deleted. In the game-look file a shader hides it, as in the game.
- Eyes have an `EyeUV` map running -1 to 1 across the disc, with up along the middle finger.
- The game-look file leaves out arm smoke, the breathing sway and live gaze. Fog wisps sit in different places, and bloom is matched by eye.

## Rebuild

    blender --background --factory-startup --python scripts/build_menu_scene.py
