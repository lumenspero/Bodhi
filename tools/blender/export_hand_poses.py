"""Read the slam hand poses from hand_poses.blend into JSON for slam_snake.py (M3.2).

Frame 10 of each armN_hand_poses action is the fist, frame 20 the open palm; an action's 'poses' property
(e.g. "fist:10,open:20,point:30") lists any others (arm 2's pointing finger for the laser). Writes, per arm,
each finger bone's local rotation (XYZ Euler, radians) in each of its poses.

    blender -b assets/work/anim/long/hand_poses.blend -P tools/blender/export_hand_poses.py -- \
        --out assets/work/anim/long/hand_poses.json
"""

import json
import sys

import bpy

POSES = {"fist": 10, "open": 20}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out = argv[argv.index("--out") + 1]
    sc = bpy.context.scene
    data = {}
    for k in range(5):
        rig = bpy.data.objects[f"Armature {k}"]
        palm = rig.data.bones["palm"]
        names = [b.name for b in palm.children_recursive]
        arm = {}
        spec = rig.animation_data.action.get("poses") if rig.animation_data and rig.animation_data.action else None
        poses = dict(POSES)
        if spec:
            poses = {name: int(fr) for name, fr in (item.split(":") for item in spec.split(","))}
        for pose, f in poses.items():
            sc.frame_set(f)
            arm[pose] = {n: list(rig.pose.bones[n].rotation_euler) for n in names}
        data[str(k)] = arm
    with open(out, "w") as fh:
        json.dump(data, fh, indent=1)
    print(f"[hand_poses] wrote {out}")


if __name__ == "__main__":
    main()
