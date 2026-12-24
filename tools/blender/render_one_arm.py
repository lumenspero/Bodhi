"""Render the split figure once per arm, with only that arm (and the body) visible.

Run from the repo root:
  blender -b -P tools\\blender\\render_one_arm.py -- --blend <blend> --render-dir <dir> [--view plus_y]

Writes two back-view PNGs per arm: one_arm_<i>.png (whole figure) and one_arm_<i>_close.png
(close-up on the middle of the back where the shoulders meet), plus all_arms.png and
all_arms_close.png for comparison.
Paths must be absolute on Windows (Blender resolves relative paths from the drive root).
"""

import argparse
import sys
from pathlib import Path

import bpy
from mathutils import Vector

BODY = "bodhi_body_lo"
BODY_FALLBACK = "bodhi_body"
ARM_COUNT = 5
VIEWS = {
    "plus_y": Vector((0.0, 1.0, 0.25)),
    "minus_y": Vector((0.0, -1.0, 0.25)),
    "plus_x": Vector((1.0, 0.0, 0.25)),
    "minus_x": Vector((-1.0, 0.0, 0.25)),
}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--blend", required=True)
    p.add_argument("--render-dir", required=True)
    p.add_argument("--view", default="plus_y", choices=sorted(VIEWS))
    args = p.parse_args(argv)
    args.blend = Path(args.blend).resolve()
    args.render_dir = Path(args.render_dir).resolve()
    return args


def main():
    args = parse_args()
    bpy.ops.wm.open_mainfile(filepath=str(args.blend))

    body = bpy.data.objects.get(BODY) or bpy.data.objects.get(BODY_FALLBACK)
    arms = [bpy.data.objects.get(f"bodhi_arm_{i}") for i in range(ARM_COUNT)]
    if body is None or any(a is None for a in arms):
        names = sorted(o.name for o in bpy.data.objects if o.type == "MESH")
        raise SystemExit(f"Need body and bodhi_arm_0..4. Mesh objects: {names}")

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = 800
    scene.render.resolution_y = 800
    scene.render.image_settings.file_format = "PNG"

    figure = [body] + arms
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for obj in figure:
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            for i in range(3):
                lo[i] = min(lo[i], world[i])
                hi[i] = max(hi[i], world[i])
    centre = (lo + hi) / 2.0
    size = max(hi - lo)

    cam_data = bpy.data.cameras.new("one_arm_cam")
    cam_data.lens = 50
    cam = bpy.data.objects.new("one_arm_cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    back_target = Vector((0.0, 0.25, -0.15))
    shots = {
        "": (centre, VIEWS[args.view].normalized() * size * 1.35),
        "_close": (back_target, Vector((0.2, 1.0, 0.4)).normalized() * 1.1),
    }
    for o in bpy.data.objects:
        if o.type == "MESH" and o is not body and o not in arms:
            o.hide_render = True

    args.render_dir.mkdir(parents=True, exist_ok=True)
    for label, show in [(f"one_arm_{i}", [arm]) for i, arm in enumerate(arms)] + [("all_arms", arms)]:
        for other in arms:
            other.hide_render = other not in show
        for suffix, (target, offset) in shots.items():
            cam.location = target + offset
            cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = str(args.render_dir / f"{label}{suffix}.png")
            bpy.ops.render.render(write_still=True)
            print(f"[one_arm] {label}{suffix} -> {scene.render.filepath}")


if __name__ == "__main__":
    main()
