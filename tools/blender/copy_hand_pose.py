"""Copy the finger poses of one Bodhi hand onto the others in hand_poses.blend (M3.2 slam hands).

Fingers are matched by anatomy, not by bone name: the thumb is the finger whose base is nearest the
wrist (palm space), the other four go across the palm from the thumb side. The palm's +Z is the palm
side and +Y points to the fingers on every hand; left hands (0, 2, 3) have the thumb at -X, right hands
(1, 4) at +X, so a pose copied between a left and a right hand is mirrored across the palm's X.

Each joint's rotation is moved as a delta from its rest, through palm space, so every hand keeps its own
finger lengths and splay.

Run:
    blender -b assets/work/anim/long/hand_poses.blend -P tools/blender/copy_hand_pose.py -- \
        --src 0 --dst 1 2 3 4 --frames 10 20 --out assets/work/anim/long/hand_poses.blend
"""

import argparse
import math
import sys

import bpy
from mathutils import Euler, Matrix


def fingers(rig):
    """Finger chains thumb first, then across the palm; and the hand's mirror sign (+1 left, -1 right)."""
    palm = rig.data.bones["palm"]
    inv = palm.matrix_local.inverted()
    chains = []
    for child in palm.children:
        chain, b = [child], child
        while len(b.children) == 1:
            b = b.children[0]
            chain.append(b)
        if len(chain) >= 2:
            chains.append(chain)
    heads = [inv @ c[0].head_local for c in chains]
    thumb = min(range(len(chains)), key=lambda i: heads[i].y)
    side = -1.0 if heads[thumb].x > 0 else 1.0     # left hands keep the thumb at -X
    rest = [i for i in range(len(chains)) if i != thumb]
    rest.sort(key=lambda i: side * math.atan2(heads[i].x, heads[i].y))
    return [chains[thumb]] + [chains[i] for i in rest], side


def rest_in_palm(rig, bone):
    return (rig.data.bones["palm"].matrix_local.inverted() @ bone.matrix_local).to_3x3()


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--src", type=int, required=True)
    p.add_argument("--dst", type=int, nargs="+", required=True)
    p.add_argument("--frames", type=int, nargs="+", default=[10, 20])
    p.add_argument("--out", required=True)
    a = p.parse_args(argv)
    sc = bpy.context.scene
    src = bpy.data.objects[f"Armature {a.src}"]
    s_fing, s_side = fingers(src)
    for f in a.frames:
        sc.frame_set(f)
        deltas = [[rest_in_palm(src, b) @ src.pose.bones[b.name].matrix_basis.to_3x3() @ rest_in_palm(src, b).transposed()
                   for b in ch] for ch in s_fing]
        for k in a.dst:
            dst = bpy.data.objects[f"Armature {k}"]
            d_fing, d_side = fingers(dst)
            S = Matrix.Diagonal((s_side * d_side, 1.0, 1.0))
            for ch_s, ch_d, ds in zip(s_fing, d_fing, deltas):
                for b, D in zip(ch_d, ds):
                    A = rest_in_palm(dst, b)
                    R = A.transposed() @ (S @ D @ S) @ A
                    pb = dst.pose.bones[b.name]
                    pb.rotation_mode = "XYZ"
                    pb.rotation_euler = R.to_euler("XYZ", Euler())
                    pb.keyframe_insert("rotation_euler", frame=f, group=b.name)
            print(f"frame {f}: arm {a.src} -> arm {k} ({'mirrored' if s_side != d_side else 'same hand'})")
    sc.frame_set(a.frames[0])
    bpy.ops.wm.save_as_mainfile(filepath=a.out, compress=True)


if __name__ == "__main__":
    main()
