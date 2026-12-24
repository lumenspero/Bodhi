"""Measure the new body against the current figure, so the head removal and arm fit can be designed.

Read-only: writes nothing except the printed report (copy it into the chat).
Run from the repo root:
    blender -b -P tools/blender/measure_body.py -- --new assets/work/body_v2/bodhi_body_lp.blend --old assets/work/bodhi_parts.blend
"""

import argparse
import sys
from pathlib import Path

import bpy  # noqa: E402
import numpy as np


def world_points(obj):
    m = obj.matrix_world
    return np.array([(m @ v.co)[:] for v in obj.data.vertices])


def load_body(path: Path, name: str):
    bpy.ops.wm.open_mainfile(filepath=str(path.resolve()))
    obj = bpy.data.objects.get(name)
    if obj is None:
        meshes = [o for o in bpy.data.objects if o.type == "MESH"]
        obj = max(meshes, key=lambda o: len(o.data.vertices))
    return obj, world_points(obj)


def report(label, pts):
    lo, hi = pts.min(axis=0), pts.max(axis=0)
    print(f"[measure] {label}: verts={len(pts)}")
    print(f"[measure]   min {np.round(lo, 3)}  max {np.round(hi, 3)}  size {np.round(hi - lo, 3)}")
    print(f"[measure]   centre x,y {np.round((lo[:2] + hi[:2]) / 2, 3)}")
    bins = np.arange(np.floor(lo[2] * 20) / 20, hi[2] + 0.05, 0.05)
    print(f"[measure]   z slice (0.05 bands): z_lo | count | x_min x_max | y_min y_max")
    for z0 in bins:
        sel = pts[(pts[:, 2] >= z0) & (pts[:, 2] < z0 + 0.05)]
        if len(sel) == 0:
            continue
        print(f"[measure]   {z0:6.2f} | {len(sel):6d} | {sel[:,0].min():6.3f} {sel[:,0].max():6.3f} | {sel[:,1].min():6.3f} {sel[:,1].max():6.3f}")


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--new", required=True, type=Path)
    p.add_argument("--old", required=True, type=Path)
    args = p.parse_args(argv)

    _, new_pts = load_body(args.new, "bodhi_body_lo")
    report("NEW body (body_v2)", new_pts)
    _, old_pts = load_body(args.old, "bodhi_body")
    report("OLD body (bodhi_parts, no arms)", old_pts)


if __name__ == "__main__":
    main()
