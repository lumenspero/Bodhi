"""List the connected pieces of the new body, so the head can be separated from the hoodie.

Read-only. Run from the repo root:
    blender -b -P tools/blender/measure_islands.py -- --new assets/work/body_v2/bodhi_body_lp.blend
"""

import argparse
import sys
from pathlib import Path

import bmesh
import bpy  # noqa: E402
import numpy as np


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--new", required=True, type=Path)
    p.add_argument("--body", default="bodhi_body_lo")
    args = p.parse_args(argv)

    bpy.ops.wm.open_mainfile(filepath=str(args.new.resolve()))
    obj = bpy.data.objects.get(args.body) or max(
        (o for o in bpy.data.objects if o.type == "MESH"), key=lambda o: len(o.data.vertices)
    )
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    seen = set()
    islands = []
    for v in bm.verts:
        if v.index in seen:
            continue
        stack, comp = [v], []
        seen.add(v.index)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.link_edges:
                w = e.other_vert(cur)
                if w.index not in seen:
                    seen.add(w.index)
                    stack.append(w)
        pts = np.array([(obj.matrix_world @ x.co)[:] for x in comp])
        islands.append((len(comp), pts.min(axis=0), pts.max(axis=0), pts.mean(axis=0)))
    islands.sort(key=lambda t: -t[0])
    print(f"[islands] {obj.name}: {len(islands)} connected pieces, {len(bm.verts)} verts")
    for n, lo, hi, c in islands[:12]:
        print(f"[islands]   verts {n:6d}  min {np.round(lo, 3)}  max {np.round(hi, 3)}  centre {np.round(c, 3)}")
    bm.free()


if __name__ == "__main__":
    main()
