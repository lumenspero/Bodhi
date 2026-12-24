"""Parent the Bodhi arm's bones into chains, using where they meet (M3.1 follow-up).

A bone's parent is the bone whose tail sits at this bone's head (within --tol). Those links are
made "connected". Hand bones that don't meet another bone (the first bone of each finger) are
parented to the palm without connecting, so nothing moves. Weights are unchanged by this step.

Run from the repo root:
    blender -b <blend> -P tools/blender/parent_bones.py -- --rig Armature --palm palm \
        --out <out.blend> --report docs/progress/M3.1_parenting_<k>.json
"""

import argparse
import json
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--rig", default="Armature")
    p.add_argument("--palm", default="palm")
    p.add_argument("--tol", type=float, default=0.005)
    p.add_argument("--loose-tol", type=float, default=0.05)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    return p.parse_args(argv)


def would_cycle(child, parent) -> bool:
    node = parent
    while node is not None:
        if node == child:
            return True
        node = node.parent
    return False


def main() -> None:
    args = parse_args()
    rig = bpy.data.objects.get(args.rig)
    if rig is None:
        raise SystemExit(f"[parent] no object named {args.rig!r}")

    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    ebs = rig.data.edit_bones
    palm = ebs.get(args.palm)
    if palm is None:
        bpy.ops.object.mode_set(mode="OBJECT")
        raise SystemExit(f"[parent] no bone named {args.palm!r}")

    wrist = palm.head.copy()
    axis = (palm.tail - palm.head).normalized()

    linked, hand_linked, loose_linked, unmatched = [], [], [], []
    for eb in ebs:
        best, best_d = None, args.tol
        for other in ebs:
            if other == eb:
                continue
            d = (other.tail - eb.head).length
            if d < best_d:
                best, best_d = other, d
        if best is not None and not would_cycle(eb, best):
            eb.parent = best
            eb.use_connect = True
            linked.append((eb.name, best.name))
            continue
        # Loose fallback for bones that nearly meet: link to the nearest tail, unconnected.
        near, near_d = None, args.loose_tol
        for other in ebs:
            if other == eb or would_cycle(eb, other):
                continue
            d = (other.tail - eb.head).length
            if d < near_d:
                near, near_d = other, d
        if near is not None:
            eb.parent = near
            eb.use_connect = False
            loose_linked.append((eb.name, near.name, round(near_d, 4)))
            continue
        in_hand = eb != palm and (eb.head - wrist).dot(axis) > 1e-4
        if in_hand and not would_cycle(eb, palm):
            eb.parent = palm
            eb.use_connect = False
            hand_linked.append((eb.name, palm.name))
        else:
            unmatched.append(eb.name)

    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out.resolve()))

    report = {
        "connected": linked,
        "hand_parented_to_palm": hand_linked,
        "loosely_linked": loose_linked,
        "unmatched": unmatched,
        "out": str(args.out),
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"[parent] connected {len(linked)}, hand to palm {len(hand_linked)}, loose {loose_linked}, unmatched {unmatched}")


if __name__ == "__main__":
    main()
