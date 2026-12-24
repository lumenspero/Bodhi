"""Put the capped new body into the arm file and check where the five arm roots meet it.

The five split arms keep their rest-pose positions from bodhi_parts.blend. Only the body is replaced.
Eyes are not touched here: they are re-placed on the new arms in a later step.

Run from the repo root:
    blender -b -P tools/blender/assemble_figure.py -- --arms assets/work/bodhi_parts.blend --body assets/work/body_v3/bodhi_body_capped.blend --out assets/work/body_v3/figure_assembled.blend --render-dir assets/work/body_v3/renders_assembled
"""

import argparse
import json
import sys
from pathlib import Path

import bmesh
import bpy  # noqa: E402
import numpy as np
from mathutils.kdtree import KDTree

ARMS = [f"bodhi_arm_{k}" for k in range(5)]


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arms", required=True, type=Path)
    p.add_argument("--body", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--render-dir", type=Path, default=None)
    p.add_argument("--stats", type=Path, default=None)
    args = p.parse_args(argv)

    bpy.ops.wm.open_mainfile(filepath=str(args.arms.resolve()))
    # The M0.3 explode moved each arm object 0.35 from the body centre before saving. Put them back at rest.
    for name in ARMS:
        arm = bpy.data.objects.get(name)
        if arm is not None:
            arm.location = (0.0, 0.0, 0.0)
            arm.rotation_euler = (0.0, 0.0, 0.0)
            arm.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()
    for name in ["bodhi_body", "bodhi_body_lo", "bodhi_body_lp"]:
        o = bpy.data.objects.get(name)
        if o is not None and o.type == "MESH":
            bpy.data.objects.remove(o, do_unlink=True)

    with bpy.data.libraries.load(str(args.body.resolve()), link=False) as (src, dst):
        dst.objects = [n for n in src.objects if n == "bodhi_body_lo"]
    body = dst.objects[0] if dst.objects else None
    if body is None:
        raise SystemExit("[assemble] bodhi_body_lo not found in the capped body file")
    body.name = "bodhi_body"
    for coll in bpy.context.scene.collection.children_recursive:
        pass
    bpy.context.scene.collection.objects.link(body)

    bpy.context.view_layer.update()
    body_pts = np.array([(body.matrix_world @ v.co)[:] for v in body.data.vertices])
    kd = KDTree(len(body_pts))
    for i, pnt in enumerate(body_pts):
        kd.insert(pnt, i)
    kd.balance()

    report = {}
    for name in ARMS:
        arm = bpy.data.objects.get(name)
        if arm is None:
            raise SystemExit(f"[assemble] {name} missing from the arm file")
        pts = np.array([(arm.matrix_world @ v.co)[:] for v in arm.data.vertices])
        d = np.array([kd.find(q)[2] for q in pts])
        report[name] = {
            "nearest_body_m": round(float(d.min()), 4),
            "verts_within_1cm": int((d < 0.01).sum()),
            "verts_inside_body_3cm": int((d < 0.03).sum()),
        }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out.resolve()))

    if args.render_dir is not None:
        args.render_dir = args.render_dir.resolve()
        args.render_dir.mkdir(parents=True, exist_ok=True)
        import math
        from mathutils import Vector

        sc = bpy.context.scene
        sc.render.engine = "BLENDER_WORKBENCH"
        sc.display.shading.light = "STUDIO"
        sc.display.shading.show_cavity = True
        sc.render.resolution_x = sc.render.resolution_y = 800
        cd = bpy.data.cameras.new("asm_cam")
        cd.lens = 50
        cam = bpy.data.objects.new("asm_cam", cd)
        sc.collection.objects.link(cam)
        sc.camera = cam
        tgt = Vector((0.0, 0.0, -0.1))
        for name, yaw, h in [("back", 180, 0.3), ("back_left", 135, 0.5), ("front", 0, 0.3), ("back_high", 180, 1.2)]:
            r, y = 2.6, math.radians(yaw)
            cam.location = tgt + Vector((r * math.sin(y), -r * math.cos(y), h))
            cam.rotation_euler = (tgt - cam.location).to_track_quat("-Z", "Y").to_euler()
            sc.render.filepath = str(args.render_dir / f"assembled_{name}.png")
            bpy.ops.render.render(write_still=True)

    print("[assemble]", json.dumps(report))
    if args.stats is not None:
        args.stats.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
