"""Hurt reaction for one of Bodhi's long arms: the hand is struck and shakes the pain off (M3.2).

Unlike the attacks, the arm does not feed out of the nexus: it stays at its rest-spread pose (the idle's
rest, the pose every action starts and ends on) and moves on top of it:

    0.00-0.10 s  recoil: the whole visible arm pulls back away from the player (the hand travels
                 RECOIL_BACK body depths), the wrist snaps back and the fingers snap open
    0.10-1.15 s  shake: a decaying side-to-side shake (about the sway axis) that whips down the outer arm
                 into the wrist, which also twists back and forth about its own axis (a quarter beat
                 behind the shake), the fingers flicking shut and open with it; the arm stays pulled back
                 until 0.3 s, then eases forward through the shake
    1.10-1.50 s  settle back into the rest pose

"Away from the player" is measured, not assumed: each bone is test-bent and the sign that moves the hand
toward +y (Bodhi faces -y) is used. Every frame (at 24 fps) is checked against Bodhi's body and the other
four arms at their rest pose (margin --margin); if anything comes closer, the whole motion is scaled down
and tried again. The clip is baked at --bake-fps keys a second, with the nexus limit held at rest.

Run on the arm's long rig file, like the attacks:
    blender -b assets/work/rig/long/bodhi_arm_K_long.blend -P tools/blender/hurt_arm.py -- --arm K \
        --others-dir assets/work/anim/long --loop-reports docs/progress \
        --out assets/work/anim/long/bodhi_arm_K_hurt.blend --report docs/progress/M3.2_hurt_K.json
Then export with   --extra-action assets/work/anim/long/bodhi_arm_K_hurt.blend:hurt   (export_arm_clips.py).
"""

import argparse
import importlib.util
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Vector
from mathutils.bvhtree import BVHTree

HERE = Path(sys.argv[sys.argv.index("-P") + 1]).resolve().parent if "-P" in sys.argv else Path(__file__).parent
sys.path.insert(0, str(HERE))
from combine_idle_check import ARM_ORDER, seg_seg_distance  # noqa: E402


def load_module(name):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    saved = sys.argv
    sys.argv = [saved[0]]
    try:
        spec.loader.exec_module(mod)
    finally:
        sys.argv = saved
    return mod


snake = load_module("swipe_snake")  # Chain, loop_report, spread_euler, add_view_mask, smoothstep
smoothstep = snake.smoothstep

TOTAL_S = 1.5        # clip length (seconds)
DISTAL = 6           # outer arm bones that bend and shake (the visible ones nearest the palm)
RECOIL_BACK = 0.3    # how far the hand pulls back (+y, away from the player), in body depths
RECOIL_HOLD = 0.3    # seconds the arm stays pulled back before easing forward
RECOIL_RETURN = 0.8  # seconds to ease forward
RECOIL_WRIST = 38.0  # degrees, the wrist's jerk back
SHAKE_ARM = 7.0      # degrees per outer bone at the shake's peak
SHAKE_WRIST = 26.0   # degrees at the wrist
TWIST_WRIST = 30.0   # degrees the wrist rolls back and forth about the palm's own axis in the shake
SHAKE_HZ = 6.5       # shakes a second
SHAKE_DECAY = 0.45   # seconds for the shake to fall to 1/e
WHIP_DELAY = 0.025   # seconds the shake lags per bone toward the hand
FINGER_OPEN = -12.0  # degrees: fingers snap open at the hit
FINGER_FLICK = 32.0  # degrees: fingers close and open with the shake


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arm", type=int, required=True, choices=[0, 1, 2, 3, 4])
    p.add_argument("--margin", type=float, default=0.03)
    p.add_argument("--others-dir", type=Path, required=True, help="folder with bodhi_arm_j_loop.blend (other arms)")
    p.add_argument("--loop-reports", type=Path, required=True, help="folder with M3.2_long_loop_j.json")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--bake-fps", type=int, default=120)
    a = p.parse_args(argv)
    for key in ("others_dir", "loop_reports", "out", "report"):
        setattr(a, key, getattr(a, key).resolve())
    return a


def hidden_bones(mesh, limit, margin=0.25):
    """Bones whose skin sits behind (or near) the nexus: not drawn, so neither moved nor checked."""
    attr = mesh.data.attributes.get("arm_s")
    if attr is None or limit is None:
        return set()
    vals = [d.value for d in attr.data]
    gname = {vg.index: vg.name for vg in mesh.vertex_groups}
    per = {}
    for v in mesh.data.vertices:
        if v.groups:
            per.setdefault(gname[max(v.groups, key=lambda g: g.weight).group], []).append(vals[v.index])
    return {n for n, vs in per.items() if sum(vs) / len(vs) > limit - margin}


def main():
    args = parse_args()
    k = args.arm
    scene = bpy.context.scene
    rig = bpy.data.objects[f"Armature {k}"]
    mesh = bpy.data.objects[f"bodhi_arm_{k}"]
    body = bpy.data.objects.get("bodhi_body")
    if body is None:
        raise SystemExit("[hurt] the long arm file has no bodhi_body in its context")
    if rig.animation_data:
        rig.animation_data.action = None
    C = snake.Chain(rig, mesh)
    info = snake.loop_report(args.loop_reports, k)
    start = info.get("sway_start_bone")
    rest_local = {start: (Vector(), snake.spread_euler(info))} if start else {}
    limit_rest = float(rig["nexus_limit"])
    hidden = hidden_bones(mesh, limit_rest)
    visible = [n for n in C.chain if n not in hidden]
    distal = visible[-DISTAL:]
    fingers = [n for n, t in C.tags.items() if t.startswith("f")]
    print(f"[hurt] arm {k}: outer bones {distal}; {len(fingers)} finger bones; nexus limit {limit_rest:.3f}")

    nexus_file = args.loop_reports / f"M3.2_long_arm_{k}.json"
    if not nexus_file.exists():
        raise SystemExit(f"[hurt] need {nexus_file.name} (from build_long_arm.py) for the nexus point")
    N_world = Vector(json.loads(nexus_file.read_text())["nexus"])

    # Body.
    BV = [body.matrix_world @ v.co for v in body.data.vertices]
    tree = BVHTree.FromPolygons(BV, [tuple(p.vertices) for p in body.data.polygons])
    depth = max(v.y for v in BV) - min(v.y for v in BV)

    def inside(p):
        votes = 0
        for d in (Vector((0, 0, 1)), Vector((1, 0, 0)), Vector((0, -1, 0))):
            hits, o = 0, p.copy()
            for _ in range(64):
                loc, _, _, _ = tree.ray_cast(o, d)
                if loc is None:
                    break
                hits += 1
                o = loc + d * 1e-5
            votes += hits % 2
        return votes >= 2

    # Other arms at their rest-spread pose, as capsules (as swipe_snake.py loads them).
    others = {}
    for j in ARM_ORDER:
        if j == k:
            continue
        f = args.others_dir / f"bodhi_arm_{j}_loop.blend"
        with bpy.data.libraries.load(str(f), link=False) as (_src, dst):
            dst.objects = [f"Armature {j}", f"bodhi_arm_{j}"]
        orig, omesh = dst.objects[0], dst.objects[1]
        coll = bpy.data.collections.get("hurt_others") or bpy.data.collections.new("hurt_others")
        if coll.name not in scene.collection.children:
            scene.collection.children.link(coll)
        coll.objects.link(orig)
        coll.objects.link(omesh)
        if orig.animation_data:
            orig.animation_data.action = None
        bpy.context.view_layer.update()
        oinfo = snake.loop_report(args.loop_reports, j)
        ostart = oinfo.get("sway_start_bone")
        OC = snake.Chain(orig, omesh)
        opose = OC.fk({ostart: (Vector(), snake.spread_euler(oinfo))} if ostart else {})
        oskip = hidden_bones(omesh, orig.get("nexus_limit"))
        caps = OC.capsules(opose, skip=oskip)
        others[j] = [c for c in caps if ((c[1] + c[2]) * 0.5 - N_world).length > 0.4]

    NEAR = 0.6

    def near_n(h, t):
        return ((h + t) * 0.5 - N_world).length < NEAR

    def issues(pose):
        caps = C.capsules(pose, skip=hidden)
        found = []
        for n, h, t, r in caps:
            if near_n(h, t):
                continue
            for i in range(5):
                q = h.lerp(t, i / 4)
                if inside(q):
                    found.append(("body", n, "inside"))
                    break
                loc, _, _, d = tree.find_nearest(q, r + args.margin)
                if loc is not None and d < r + args.margin:
                    found.append(("body", n, round(d - r, 3)))
                    break
        for j, oc in others.items():
            for n, h, t, r in caps:
                if near_n(h, t):
                    continue
                for on, oh, ot, orr in oc:
                    g = seg_seg_distance(h, t, oh, ot) - r - orr
                    if g < args.margin:
                        found.append((f"arm{j}", n, on, round(g, 3)))
                        break
        return found

    # "Back": for each bone, the sign of a bend about X that moves the hand away from the player (+y).
    rest_pose = C.fk(rest_local)
    mid_tip = next((n for n, t in C.tags.items() if t == "f2_2"), "palm")
    away = (rig.matrix_world.inverted().to_3x3() @ Vector((0, 1, 0))).normalized()

    def tip(pose):
        return pose[mid_tip] @ Vector((0, C.length[mid_tip], 0))

    back_sign = {}
    for n in visible + ["palm"]:
        test = dict(rest_local)
        base = test.get(n, (Vector(), Euler()))[1]
        test[n] = (Vector(), Euler((base.x + math.radians(10), base.y, base.z)))
        moved = tip(C.fk(test)) - tip(rest_pose)
        back_sign[n] = 1.0 if moved.dot(away) >= 0 else -1.0
    print(f"[hurt] arm {k}: back signs {back_sign}")

    # The arm's recoil: every visible bone bends "back" (its measured sign), more toward the hand; its
    # size is solved so the hand travels RECOIL_BACK body depths away from the player.
    nvis = len(visible)
    recoil_w = {n: back_sign[n] * (i + 1) / nvis for i, n in enumerate(visible)}

    def with_recoil(scale):
        loc = {n: (v[0].copy(), v[1].copy()) for n, v in rest_local.items()}
        for n, w in recoil_w.items():
            l0, e = loc.get(n, (Vector(), Euler()))
            loc[n] = (l0, Euler((e.x + w * scale, e.y, e.z)))
        return loc

    want = RECOIL_BACK * depth
    recoil_scale = 0.05
    for _ in range(6):
        moved = (tip(C.fk(with_recoil(recoil_scale))) - tip(rest_pose)).dot(away)
        if moved <= 1e-6:
            break
        recoil_scale *= want / moved
    moved = (tip(C.fk(with_recoil(recoil_scale))) - tip(rest_pose)).dot(away)
    print(f"[hurt] arm {k}: recoil {math.degrees(recoil_scale):.1f} deg at the hand's end of the arm "
          f"moves the hand back {moved:.3f} (want {want:.3f}, {RECOIL_BACK} body depths)")

    def local_at(t, amp):
        env = smoothstep(t / 0.06) * (1.0 - smoothstep((t - 1.1) / 0.4))
        snap = smoothstep(t / 0.12) if t < 0.12 else math.exp(-(t - 0.12) / 0.35)
        pull = smoothstep(t / 0.1) * (1.0 - smoothstep((t - RECOIL_HOLD) / RECOIL_RETURN))

        def shake(tt):
            return 0.0 if tt < 0.1 else math.sin(2 * math.pi * SHAKE_HZ * (tt - 0.1)) * math.exp(-(tt - 0.1) / SHAKE_DECAY)

        local = {n: (v[0].copy(), v[1].copy()) for n, v in rest_local.items()}

        def add(n, dx, dz, dy=0.0):
            loc, e = local.get(n, (Vector(), Euler()))
            local[n] = (loc, Euler((e.x + dx, e.y + dy, e.z + dz)))

        for n, w in recoil_w.items():
            add(n, w * recoil_scale * pull * amp, 0.0)
        for i, n in enumerate(distal):
            add(n, 0.0, math.radians(SHAKE_ARM) * (i + 1) / len(distal) * shake(t - i * WHIP_DELAY) * env * amp)
        wrist_t = t - len(distal) * WHIP_DELAY
        add("palm",
            back_sign["palm"] * math.radians(RECOIL_WRIST) * snap * env * amp,
            math.radians(SHAKE_WRIST) * shake(wrist_t) * env * amp,
            # The twist: about the palm bone's own axis (Y), a quarter beat behind the shake.
            math.radians(TWIST_WRIST) * shake(wrist_t - 0.25 / SHAKE_HZ) * env * amp)
        flick = 0.5 + 0.5 * math.sin(2 * math.pi * SHAKE_HZ * (t - 0.1) + math.pi)
        decay = math.exp(-max(0.0, t - 0.1) / SHAKE_DECAY)
        curl = (math.radians(FINGER_OPEN) * snap + math.radians(FINGER_FLICK) * flick * decay * (t > 0.1)) * env * amp
        for n in fingers:
            add(n, curl, 0.0)
        return local

    # Fit: shrink the motion until every frame is clear.
    frames24 = int(round(TOTAL_S * 24)) + 1
    amp, problems = 1.0, []
    for attempt in range(8):
        problems = []
        for f in range(1, frames24 + 1):
            found = issues(C.fk(local_at((f - 1) / 24.0, amp)))
            if found:
                problems.append((f, found[:3]))
        if not problems:
            break
        print(f"[hurt] amplitude {amp:.2f}: {len(problems)} frames too close, e.g. {problems[0]}")
        amp *= 0.85
    if problems:
        print(f"[hurt] WARNING: still {len(problems)} close frames at amplitude {amp:.2f}")
    else:
        print(f"[hurt] clear of the body and the other arms on every frame at amplitude {amp:.2f} (margin {args.margin})")

    # Bake.
    rig.animation_data_create()
    action = bpy.data.actions.new(f"arm{k}_hurt")
    rig.animation_data.action = action
    n_keys = int(round(TOTAL_S * args.bake_fps)) + 1
    for F in range(1, n_keys + 1):
        local = local_at((F - 1) / args.bake_fps, amp)
        for pb in rig.pose.bones:
            loc, eul = local.get(pb.name, (Vector(), Euler()))
            pb.rotation_mode = "XYZ"
            pb.location = loc
            pb.rotation_euler = eul
            pb.keyframe_insert("location", frame=F)
            pb.keyframe_insert("rotation_euler", frame=F)
        rig["nexus_limit"] = limit_rest
        rig.keyframe_insert('["nexus_limit"]', frame=F)
    action["bake_fps"] = args.bake_fps
    action.use_frame_range = True
    action.frame_start, action.frame_end = 1, n_keys
    print(f"[hurt] baked {n_keys} keys at {args.bake_fps} fps ({TOTAL_S} s)")

    snake.add_view_mask(mesh, rig)
    scene.frame_start, scene.frame_end = 1, n_keys
    scene.frame_set(1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({
        "arm": k, "action": action.name, "seconds": TOTAL_S, "bake_fps": args.bake_fps, "keys": n_keys,
        "amplitude": amp, "recoil_back": moved, "recoil_back_depths": RECOIL_BACK, "outer_bones": distal, "back_signs": back_sign, "nexus_limit": limit_rest,
        "problem_frames": [p[0] for p in problems],
    }, indent=2), encoding="utf-8")
    print(f"[hurt] wrote action {action.name} -> {args.out}")


if __name__ == "__main__":
    main()
