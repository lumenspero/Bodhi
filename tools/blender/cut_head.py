"""Remove the head and hair from the new body, then fit it into the old figure's frame.

The new body is one connected mesh, so the head is cut out by a sphere. The sphere is
given in the NEW body's frame (before the fit). The fit is uniform scale plus shift:
    old = new * FIT_SCALE + FIT_SHIFT
which lines up the feet, hood tip and shoulders with the current figure, so the five
split arms keep their positions.

Run from the repo root, once per candidate radius, and render each result:
    blender -b -P tools/blender/cut_head.py -- --new assets/work/body_v2/bodhi_body_lp.blend --out assets/work/body_v3/bodhi_body_fit.blend --centre 0,-0.02,0.49 --radius 0.22
    blender -b -P tools/blender/render_body.py -- --blend assets/work/body_v3/bodhi_body_fit.blend --out-dir assets/work/body_v3/renders
"""

import argparse
import json
import sys
from pathlib import Path

import bmesh
import bpy  # noqa: E402
from mathutils import Vector

FIT_SCALE = 0.554
FIT_SHIFT = Vector((0.0, -0.036, -0.375))


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--new", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--centre", required=True, help="x,y,z in the new body frame")
    p.add_argument("--radius", required=True, type=float)
    p.add_argument("--body", default="bodhi_body_lo")
    p.add_argument("--stats", type=Path, default=None)
    args = p.parse_args(argv)

    centre = Vector(tuple(float(v) for v in args.centre.split(",")))
    bpy.ops.wm.open_mainfile(filepath=str(args.new.resolve()))
    obj = bpy.data.objects.get(args.body)
    if obj is None:
        raise SystemExit(f"[cut] no object named {args.body!r}")
    if obj.mode == "EDIT":
        # A file saved from Edit Mode keeps its vertices in the edit buffer. Leave edit mode so they are written to the mesh.
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="OBJECT")

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    inside = [v for v in bm.verts if (v.co - centre).length < args.radius]
    bmesh.ops.delete(bm, geom=inside, context="VERTS")
    for v in bm.verts:
        v.co = v.co * FIT_SCALE + FIT_SHIFT
    bm.normal_update()
    open_edges = sum(1 for e in bm.edges if e.is_boundary)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()

    stats = {
        "centre_new_frame": list(centre),
        "radius": args.radius,
        "verts_removed": len(inside),
        "verts_left": len(obj.data.vertices),
        "open_edges_after_cut": open_edges,
        "fit_scale": FIT_SCALE,
        "fit_shift": list(FIT_SHIFT),
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out.resolve()))
    if args.stats is not None:
        args.stats.write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print("[cut]", json.dumps(stats))


if __name__ == "__main__":
    main()
