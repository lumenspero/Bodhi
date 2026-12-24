"""Close the open edges left by the head cut, so the hood opening becomes a solid void.

Run from the repo root:
    blender -b -P tools/blender/cap_opening.py -- --blend assets/work/body_v3/bodhi_body_fit.blend --out assets/work/body_v3/bodhi_body_capped.blend
"""

import argparse
import json
import sys
from pathlib import Path

import bmesh
import bpy  # noqa: E402


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--blend", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    p.add_argument("--body", default="bodhi_body_lo")
    p.add_argument("--stats", type=Path, default=None)
    args = p.parse_args(argv)

    bpy.ops.wm.open_mainfile(filepath=str(args.blend.resolve()))
    obj = bpy.data.objects.get(args.body)
    if obj is None:
        raise SystemExit(f"[cap] no object named {args.body!r}")
    if obj.mode == "EDIT":
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="OBJECT")

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.edges.ensure_lookup_table()
    before = sum(1 for e in bm.edges if e.is_boundary)
    boundary = [e for e in bm.edges if e.is_boundary]
    result = bmesh.ops.holes_fill(bm, edges=boundary, sides=0)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    after = sum(1 for e in bm.edges if e.is_boundary)
    nonmanifold = sum(1 for e in bm.edges if not e.is_manifold)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()

    stats = {
        "open_edges_before": before,
        "open_edges_after": after,
        "non_manifold_edges_after": nonmanifold,
        "faces_added": len(result.get("faces", [])),
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out.resolve()))
    if args.stats is not None:
        args.stats.write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print("[cap]", json.dumps(stats))


if __name__ == "__main__":
    main()
