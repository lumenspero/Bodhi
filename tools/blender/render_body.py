"""Render the bodhi_body mesh alone from several angles, for checking the back and hood.

Run from the repo root:
    blender -b -P tools/blender/render_body.py -- --blend assets/work/body_v2/bodhi_body_lp.blend --out-dir assets/work/body_v2/renders

Writes <out-dir>/body_<view>.png for back, back_left, back_right, side, top and front.
Hides every other mesh, so the arms are not drawn.
"""

import argparse
import math
import sys
from pathlib import Path

import bpy  # noqa: E402
from mathutils import Vector

VIEWS = [("back", 180, 0.3), ("back_left", 135, 0.5), ("back_right", 225, 0.5),
         ("side", 270, 0.2), ("top", 180, 2.4), ("front", 0, 0.3)]


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--blend", required=True, type=Path)
    p.add_argument("--out-dir", required=True, type=Path)
    p.add_argument("--body", default="bodhi_body_lo")
    args = p.parse_args(argv)

    bpy.ops.wm.open_mainfile(filepath=str(args.blend.resolve()))
    body = bpy.data.objects.get(args.body)
    if body is None:
        raise SystemExit(f"[render] no object named {args.body!r} in {args.blend}")
    for o in bpy.data.objects:
        if o.type == "MESH" and o is not body:
            o.hide_render = True
            o.hide_viewport = True

    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"
    sc.display.shading.light = "STUDIO"
    sc.display.shading.show_cavity = True
    sc.render.resolution_x = sc.render.resolution_y = 800
    cd = bpy.data.cameras.new("render_cam")
    cd.lens = 50
    cam = bpy.data.objects.new("render_cam", cd)
    sc.collection.objects.link(cam)
    sc.camera = cam

    tgt = Vector((0.0, 0.0, -0.15))
    # Blender resolves relative output paths from the drive root on Windows, so pass absolute paths.
    args.out_dir = args.out_dir.resolve()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    for name, yaw, h in VIEWS:
        r, y = 2.4, math.radians(yaw)
        cam.location = tgt + Vector((r * math.sin(y), -r * math.cos(y), h))
        cam.rotation_euler = (tgt - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = str(args.out_dir / f"body_{name}.png")
        bpy.ops.render.render(write_still=True)
    print(f"[render] wrote {len(VIEWS)} views to {args.out_dir}")


if __name__ == "__main__":
    main()
