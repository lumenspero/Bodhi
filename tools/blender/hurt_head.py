"""Hurt reaction for Bodhi's head (struck in the face eye): snap back, twist side to side, settle.

Runs on the rigged body (rig_body.py). Keys the head bone at --bake-fps keys a second (action
"head_hurt"). Every frame (24 fps) the head-weighted skin is measured against the five arms at their
rest pose (their loop blends), outside the nexus where they leave the back: the report gives the
closest gap at rest and through the clip, so the recoil can be checked against the arm roots.

    blender -b -P tools/blender/hurt_head.py -- --blend assets/work/body_rig/bodhi_body_rig.blend \
        --others-dir assets/work/anim/long --out assets/work/body_rig/bodhi_body_hurt.blend \
        --report docs/progress/M3_body_hurt.json
(or python3 with the bpy module). The rig comes from rig_body.py.
"""
import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Vector

TOTAL_S = 1.4
BACK_DEG = 24.0      # the head snaps back (pitch) at the hit
TWIST_DEG = 20.0     # the side-to-side twist (yaw) at its peak
ROLL_DEG = 6.0       # a little roll with the twist
TWIST_HZ = 2.6
DECAY = 0.5          # seconds for the twist to fall to 1/e


def smooth(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)


def angles(t):
    """Head (pitch, yaw, roll) in radians, t seconds after the hit."""
    end = 1.0 - smooth((t - 1.0) / 0.4)
    back = smooth(t / 0.09) if t < 0.09 else math.exp(-(t - 0.09) / 0.45)
    tt = max(0.0, t - 0.08)
    wave = math.exp(-tt / DECAY) * smooth(tt / 0.05)
    yaw = math.radians(TWIST_DEG) * math.sin(2 * math.pi * TWIST_HZ * tt) * wave
    roll = math.radians(ROLL_DEG) * math.sin(2 * math.pi * TWIST_HZ * tt + math.pi / 2) * wave
    return (-math.radians(BACK_DEG) * back * end, yaw * end, roll * end)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--blend", required=True)
    p.add_argument("--others-dir", type=Path, required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--bake-fps", type=int, default=120)
    a = p.parse_args(argv)
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    sc = bpy.context.scene
    rig = bpy.data.objects["bodhi_body_rig"]
    body = bpy.data.objects["bodhi_body"]
    pb = rig.pose.bones["head"]
    pb.rotation_mode = "XYZ"

    # The arms at rest, as segments with radii (the chain past where they leave the back).
    here = Path(__file__).resolve().parent  # tools/blender (combine_idle_check.py sits beside it)
    sys.path.insert(0, str(here))
    sys.path.insert(0, str(here / "tools" / "blender"))
    from combine_idle_check import capsule_radii, seg_seg_distance  # noqa: E402
    caps = []
    for j in range(5):
        with bpy.data.libraries.load(str(a.others_dir / f"bodhi_arm_{j}_loop.blend"), link=False) as (_s, dst):
            dst.objects = [f"Armature {j}", f"bodhi_arm_{j}"]
        arm, amesh = dst.objects
        sc.collection.objects.link(arm)
        sc.collection.objects.link(amesh)
        if arm.animation_data:
            arm.animation_data.action = None
        limit = arm.get("nexus_limit")
        attr = amesh.data.attributes.get("arm_s")
        gname = {vg.index: vg.name for vg in amesh.vertex_groups}
        per = {}
        if attr is not None:
            vals = [d.value for d in attr.data]
            for v in amesh.data.vertices:
                if v.groups:
                    per.setdefault(gname[max(v.groups, key=lambda g: g.weight).group], []).append(vals[v.index])
        bpy.context.view_layer.update()
        names = [b.name for b in arm.data.bones]
        radii = capsule_radii(arm, amesh, names, 1.0)
        for b in arm.pose.bones:
            vs = per.get(b.name)
            if limit is not None and vs and sum(vs) / len(vs) > limit:
                continue  # hidden behind the nexus
            h = arm.matrix_world @ b.head
            t_ = arm.matrix_world @ b.tail
            caps.append((j, b.name, h, t_, radii.get(b.name, 0.0)))
    print(f"[head] {len(caps)} visible arm bones to check against")

    hg = body.vertex_groups["head"].index
    head_vi = [v.index for v in body.data.vertices if any(g.group == hg and g.weight > 0.2 for g in v.groups)]

    def head_gap():
        dg = bpy.context.evaluated_depsgraph_get()
        ev = body.evaluated_get(dg)
        me = ev.to_mesh()
        pts = [ev.matrix_world @ me.vertices[i].co for i in head_vi[::3]]
        ev.to_mesh_clear()
        best = (1e9, None)
        for j, n, h, t_, r in caps:
            for q in pts:
                d = seg_seg_distance(q, q, h, t_) - r
                if d < best[0]:
                    best = (d, (j, n))
        return best

    pb.rotation_euler = Euler((0, 0, 0))
    bpy.context.view_layer.update()
    rest_gap = head_gap()
    worst = (1e9, None, 0)
    for f in range(int(TOTAL_S * 24) + 1):
        pb.rotation_euler = Euler(angles(f / 24.0))
        bpy.context.view_layer.update()
        g = head_gap()
        if g[0] < worst[0]:
            worst = (g[0], g[1], f)
    print(f"[head] closest head skin to an arm: at rest {rest_gap[0]:.4f} ({rest_gap[1]}), "
          f"through the clip {worst[0]:.4f} ({worst[1]}, frame {worst[2]})")

    for o in list(sc.objects):
        if o not in (rig, body) and not o.name.startswith("eye_face"):
            bpy.data.objects.remove(o, do_unlink=True)
    rig.animation_data_create()
    act = bpy.data.actions.new("head_hurt")
    rig.animation_data.action = act
    n = int(round(TOTAL_S * a.bake_fps)) + 1
    for F in range(1, n + 1):
        pb.rotation_euler = Euler(angles((F - 1) / a.bake_fps))
        pb.keyframe_insert("rotation_euler", frame=F)
        rig.pose.bones["root"].rotation_mode = "XYZ"
        rig.pose.bones["root"].keyframe_insert("rotation_euler", frame=F)
    act["bake_fps"] = a.bake_fps
    act.use_frame_range = True
    act.frame_start, act.frame_end = 1, n
    act.use_fake_user = True
    sc.frame_start, sc.frame_end = 1, n
    bpy.ops.wm.save_as_mainfile(filepath=a.out)
    a.report.write_text(json.dumps({
        "seconds": TOTAL_S, "bake_fps": a.bake_fps, "keys": n, "back_deg": BACK_DEG, "twist_deg": TWIST_DEG,
        "roll_deg": ROLL_DEG, "twist_hz": TWIST_HZ, "arm_gap_rest": rest_gap[0], "arm_gap_min": worst[0],
        "arm_gap_min_frame": worst[2], "arm_gap_min_bone": list(worst[1]) if worst[1] else None}, indent=2))
    print(f"[head] baked {n} keys -> {a.out}")


if __name__ == "__main__":
    main()
