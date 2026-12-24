"""Reweight only the hand of a rigged Bodhi arm (M3.1 follow-up).

The saved automatic weights are kept for the arm and spine. Vertices past the palm point are
reweighted to the palm and finger bones by distance, so each finger moves with its own bones.

Run from the repo root:
    blender -b <blend> -P tools/blender/fix_hand_weights.py -- --mesh bodhi_arm_0 --rig Armature \
        --out <out.blend> --report docs/progress/M3.1_hand_weights_<k>.json
"""

import argparse
import json
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rig_math import Segment, distance_weights  # noqa: E402

MIN_FINGERS = 5  # the palm is the bone with at least this many children
NEAREST_BONES = 3


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--mesh", required=True)
    p.add_argument("--rig", default="Armature")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--hand-bones", nargs="*", default=None,
                   help="Explicit hand bone names (palm included). Overrides the position test.")
    return p.parse_args(argv)


def find_palm(rig: bpy.types.Object) -> bpy.types.Bone:
    """The bone named 'palm'. Rename the palm bone to 'palm' in Blender once, and the script finds it."""
    palm = rig.data.bones.get("palm")
    if palm is None:
        names = [b.name for b in rig.data.bones]
        raise SystemExit(f"[hand] no bone named 'palm'. Rename the palm bone to 'palm'. Bones: {names}")
    return palm


def hand_bones(rig: bpy.types.Object, palm: bpy.types.Bone, axis: Vector, wrist: Vector) -> list[bpy.types.Bone]:
    """The palm, plus every bone whose head lies past the wrist along the arm. Needs no parenting."""
    out = []
    for b in rig.data.bones:
        head = rig.matrix_world @ b.head_local
        if b == palm or (head - wrist).dot(axis) > 1e-4:
            out.append(b)
    return out


def hand_segments(rig: bpy.types.Object, bones: list[bpy.types.Bone]) -> list[Segment]:
    return [
        Segment(b.name, tuple(rig.matrix_world @ b.head_local), tuple(rig.matrix_world @ b.tail_local))
        for b in bones
    ]


def main() -> None:
    args = parse_args()
    mesh = bpy.data.objects.get(args.mesh)
    rig = bpy.data.objects.get(args.rig)
    if mesh is None or rig is None:
        raise SystemExit(f"[hand] missing object: mesh={mesh is not None} rig={rig is not None}")

    palm = find_palm(rig)
    head = Vector(rig.matrix_world @ palm.head_local)
    tail = Vector(rig.matrix_world @ palm.tail_local)
    axis = (tail - head).normalized()

    if args.hand_bones:
        missing = [n for n in args.hand_bones if rig.data.bones.get(n) is None]
        if missing:
            raise SystemExit(f"[hand] bones not found: {missing}")
        hb = [rig.data.bones[n] for n in args.hand_bones]
    else:
        hb = hand_bones(rig, palm, axis, head)
    segs = hand_segments(rig, hb)
    seg_names = {s.name for s in segs}
    print(f"[hand] palm bone: {palm.name}; hand bones ({len(seg_names)}): {sorted(seg_names)}")

    # Make sure every hand bone has a vertex group, so there is something to write weights into.
    for name in seg_names:
        if name not in mesh.vertex_groups:
            mesh.vertex_groups.new(name=name)

    changed = 0
    for v in mesh.data.vertices:
        world = mesh.matrix_world @ v.co
        if (world - tail).dot(axis) <= 0.0:
            continue  # arm and spine: keep the saved automatic weights
        weights = distance_weights(tuple(world), segs, nearest=NEAREST_BONES)
        for g in list(v.groups):
            mesh.vertex_groups[g.group].remove([v.index])
        for name, w in weights.items():
            mesh.vertex_groups[name].add([v.index], w, "REPLACE")
        changed += 1

    bpy.ops.wm.save_as_mainfile(filepath=str(args.out.resolve()))

    report = {
        "mesh": args.mesh,
        "rig": args.rig,
        "hand_vertices_reweighted": changed,
        "total_vertices": len(mesh.data.vertices),
        "hand_bones": sorted(seg_names),
        "out": str(args.out),
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"[hand] reweighted {changed} of {len(mesh.data.vertices)} vertices -> {args.out}")


if __name__ == "__main__":
    main()
