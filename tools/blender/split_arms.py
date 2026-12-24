"""Split the five-arm Bodhi file into one file per arm, for per-arm animation.

For each arm k the file is reopened, then everything except that arm is removed. The kept set is:
  - the mesh bodhi_arm_k,
  - the armature its Armature modifier points to,
  - its eye objects (eye_arm_k_*) and its finger empties (arm{k}_*).

Run from the repo root:
    blender -b <src.blend> -P tools/blender/split_arms.py -- --src <src.blend> \
        --out-dir <dir> --report <report.json>
"""

import argparse
import json
import sys
from pathlib import Path

import bpy

ARMS = range(5)


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--src", type=Path, required=True)
    p.add_argument("--out-dir", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    return p.parse_args(argv)


def arm_objects(k: int) -> tuple[set, str]:
    """Objects to keep for arm k, and a note on how its armature was found."""
    mesh = bpy.data.objects.get(f"bodhi_arm_{k}")
    if mesh is None:
        raise SystemExit(f"[split] no mesh named bodhi_arm_{k}")
    rigs = {m.object for m in mesh.modifiers if m.type == "ARMATURE" and m.object is not None}
    note = "armature from Armature modifier"
    if not rigs:
        by_name = bpy.data.objects.get(f"Armature {k}")
        if by_name is not None:
            rigs = {by_name}
            note = f"armature found by name 'Armature {k}', no modifier yet"
        else:
            note = "no armature found; mesh and empties only"
    keep = {mesh} | rigs
    prefixes = (f"arm{k}_", f"eye_arm_{k}_")
    for obj in bpy.data.objects:
        if obj.name.startswith(prefixes):
            keep.add(obj)
    return keep, note


def main() -> None:
    args = parse_args()
    report = {}
    for k in ARMS:
        bpy.ops.wm.open_mainfile(filepath=str(args.src.resolve()))
        keep, note = arm_objects(k)
        for obj in list(bpy.data.objects):
            if obj not in keep:
                bpy.data.objects.remove(obj, do_unlink=True)
        out = args.out_dir / f"bodhi_arm_{k}.blend"
        out.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(out.resolve()))
        names = sorted(o.name for o in keep)
        report[f"arm_{k}"] = {"file": str(out), "objects": names, "armature": note}
        print(f"[split] arm {k}: {len(names)} objects, {note} -> {out}")

    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
