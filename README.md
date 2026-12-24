# Bodhi

A boss fight in the browser, made with Three.js and TypeScript. You are Branch, an archer with
glowing antlers. Bodhi sits at the far end of a dark hall with five spectral arms, an eye in every
palm and one under his hood.

**[Play it](https://lumenspero.github.io/Bodhi/)**

![Bodhi on his throne, with the menu](docs/screenshot-menu.jpg)

## How to play

- Shoot the pawns that march at you. When enough have fallen, one of Bodhi's palm eyes opens.
- Shoot the open eye to destroy the hand, then hit the eye under his hood while it is exposed.
- Ringing a bell with an arrow stuns him for a moment.
- One hit ends your run: a pawn, a slam, a swipe or the laser.

**Volley** is one full fight. In **Endless**, Bodhi keeps coming back, and it gets harder.

| Action | Keyboard and mouse          | Touch                  |
| ------ | --------------------------- | ---------------------- |
| Move   | WASD or arrow keys          | Drag on the left half  |
| Look   | Mouse                       | Drag on the right half |
| Aim    | Hold the right mouse button | Aim button             |
| Shoot  | Left mouse button or Space  | Fire button            |
| Pause  | Esc                         |                        |

## Run it yourself

Needs Node 22.

```bash
npm install
npm run dev      # http://localhost:5173
npm test
npm run build    # the finished site, in dist/
```

The room's stone textures are not included (see below). Without them the walls and floor are plain,
and everything else is the same. The browser logs a warning for each missing file.

`DEBUG_PANEL` in `src/game/config.ts` turns on a panel for tuning and testing. The pages
`bodhi-clips.html`, `branch-clips.html`, `pawn-clips.html` and `revival-clips.html` show the
animations on their own while the dev server runs.

## What is where

| Folder                | Contents                                                           |
| --------------------- | ------------------------------------------------------------------ |
| `src/`, `tests/`      | The game and its tests                                             |
| `public/models/`      | The models the game loads                                          |
| `assets/source/`      | Original characters and concept art                                |
| `assets/work/`        | Blender files behind the shipped models and animations             |
| `assets/prints/`      | Print artwork                                                      |
| `tools/`              | Scripts that build the models (Blender 5.3, Node, Python)          |
| `blender_menu_scene/` | The menu scene in Blender, with its hatching and watercolour looks |
| `docs/`               | Design notes, and measurements that the Blender scripts read       |

Large source files use [Git LFS](https://git-lfs.com). To skip them and get only the game, clone with
`GIT_LFS_SKIP_SMUDGE=1 git clone ...`.

## Files that are not here

- **Stone and moss textures:** Quixel Megascans, under the Fab Standard License, which does not cover
  handing out the files themselves. To use your own copies, put 1k maps in `public/textures/`; the
  folder and file names are in `src/game/config.ts`.
- **Raw Mixamo animations:** only needed to rebuild `branch_player.glb` with
  `tools/blender/combine_branch_anim.py`, which lists them by name.

The 3D models were generated with [Meshy](https://www.meshy.ai) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) and reworked in Blender. The pawns' marble is Marble Rock 02 from [Poly Haven](https://polyhaven.com).

## Licence

The code is under the [MIT licence](LICENSE). The 3D models are [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) as Meshy generated them. All rights are reserved on the changes made to them and on the other artwork. [LICENSE-ASSETS.md](LICENSE-ASSETS.md) has the details.
