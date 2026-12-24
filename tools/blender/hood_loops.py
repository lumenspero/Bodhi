"""Report the open edge loops on the body after the hood cap is deleted (M2.5 hood fix, step 1).

Writes one entry per boundary loop: vertex count, centroid, bounding box, perimeter and the mean
outward normal of the faces along it. The close-and-fold script (step 2) is written from this.

Run from the repo root:
    blender -b assets/work/body_v3/figure_shoulders_hood.blend -P tools/blender/hood_loops.py -- \
        --object bodhi_body --out assets/work/body_v3/M2.5_hood_loops.json
"""

import argparse
import json
import sys
from pathlib import Path

import bmesh
import bpy


def boundary_loops(bm: bmesh.types.BMesh) -> list[list[bmesh.types.BMEdge]]:
    """Groups boundary edges into connected loops."""
    remaining = {e for e in bm.edges if e.is_boundary}
    loops: list[list[bmesh.types.BMEdge]] = []
    while remaining:
        start = remaining.pop()
        loop = [start]
        frontier = [start]
        while frontier:
            edge = frontier.pop()
            for vert in edge.verts:
                for other in vert.link_edges:
                    if other in remaining:
                        remaining.remove(other)
                        loop.append(other)
                        frontier.append(other)
        loops.append(loop)
    return loops


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--object", default="bodhi_body")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)

    obj = bpy.data.objects.get(args.object)
    if obj is None:
        names = [o.name for o in bpy.data.objects if o.type == "MESH"]
        raise SystemExit(f"[hood] no object {args.object!r}; meshes: {names}")
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    bm.normal_update()

    report = []
    for loop in sorted(boundary_loops(bm), key=len, reverse=True):
        verts = {v for e in loop for v in e.verts}
        xs = [v.co.x for v in verts]
        ys = [v.co.y for v in verts]
        zs = [v.co.z for v in verts]
        normal = [0.0, 0.0, 0.0]
        for edge in loop:
            for face in edge.link_faces:
                for i in range(3):
                    normal[i] += face.normal[i]
        report.append(
            {
                "verts": len(verts),
                "edges": len(loop),
                "centroid": [sum(xs) / len(xs), sum(ys) / len(ys), sum(zs) / len(zs)],
                "min": [min(xs), min(ys), min(zs)],
                "max": [max(xs), max(ys), max(zs)],
                "perimeter": sum(e.calc_length() for e in loop),
                "face_normal_sum": normal,
            }
        )
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps({"object": obj.name, "loops": report}, indent=2))
    print(f"[hood] {len(report)} open loops on {obj.name} -> {args.out}")
    bm.free()


if __name__ == "__main__":
    main()
