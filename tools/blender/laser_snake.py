"""Laser attack for Bodhi's arm 2 (top arm): rise, aim poses, return (M3.2).

The arm is the slam's snake (slam_snake.py): joints at fixed distances along one path from the nexus, the
nexus limit keyed so length appears only as it leaves the nexus. Three phases, one run each:

  rise    rest -> the arm arches up and over Bodhi's head, the fingers closing into the point (hand_poses.blend
          frame 30) on the way and the hand turning toward its aim, ending in the centre aim pose (CENTRE_AIM). 30 frames.
  aim     held poses, one per frame: the arm arched over the head, the index finger pointing at a spot in the
          arena, for each (yaw, distance) in AIM_YAWS x AIM_DISTS (game metres from Bodhi's centre, at
          AIM_HEIGHT above the floor). The game blends the four around the player (bilinear) to track them.
  return  the centre aim pose -> back over the top -> rest, the fingers relaxing. 36 frames.

Game scale: the figure is scaled so its top reaches GAME_TOP metres (main.ts), so a game distance d is
d / scale figure units from the figure's centre.

Run (Blender or bpy) on arm 2's long rig file, once per phase:
    blender -b assets/work/rig/long/bodhi_arm_2_long.blend -P tools/blender/laser_snake.py -- --arm 2 --phase aim \
        --others-dir assets/work/anim/long --loop-reports docs/progress --hand-poses assets/work/anim/long/hand_poses.json \
        --out assets/work/anim/long/bodhi_arm_2_laser_aim.blend --report docs/progress/M3.2_laser_aim_2.json
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

_here = Path(sys.argv[sys.argv.index("-P") + 1]).resolve().parent if "-P" in sys.argv else Path(__file__).parent
sys.path.insert(0, str(_here))
from combine_idle_check import ARM_ORDER, capsule_radii, hand_tags, seg_seg_distance  # noqa: E402

TARGETS = {4: (-0.9, 1.3), 1: (-0.45, 1.75), 2: (0.0, 1.9), 3: (0.45, 1.6), 0: (0.9, 1.2)}
MAX_DIST = 2.0
TOTAL = 34         # set per phase in main()
CONTACT = 51       # mid-sweep (the hit): reported like the slam's contact
SWEEP = range(1, 1)  # set per phase in main(): frames the hand must hold (no push)
import os
H1 = float(os.environ.get("SWIPE_H1", 0.35))  # curve pull out of the shoulder line (fraction of the chord)
H2 = float(os.environ.get("SWIPE_H2", 0.5))  # curve pull into the hand along the forearm
DRAG = 0.5         # how far the curve near the hand bends toward the lagged hand (fraction of the lag)
DRAG_MAX = 0.22    # metres
WAVE_A = 0.012     # travelling wave amplitude (metres) down the arm outside the hit
LIFT_FINGERS = False
END_CARRY = float(os.environ.get('SWIPE_CARRY', 2.0))  # speed kept through the band's end (tangent scale)
E_TURN = 28.0      # most the forearm turns off the arm's line during the sweep (degrees)
SKIM = 0.03        # lowest hand skin above the ground through the sweep
# Arm 4's sweep over the floor (world x, y; Bodhi faces -y), from the overhead sketch; frames per point.
GAME_TOP = 10.0     # metres: the figure's top in the game (config.ts BODHI.topArmHeight)
AIM_YAWS = list(range(-90, 91, 15))   # degrees, 0 = straight ahead, + = Bodhi's left (+x)
AIM_DISTS = [5.0, 8.0, 12.0, 18.0, 25.0, 34.0, 45.0]   # metres from Bodhi's centre, along the floor
AIM_HEIGHT = 1.0    # metres above the floor (the player's middle)
CENTRE_AIM = (0.0, 25.0)  # (yaw, distance): the pose the rise ends in and the return starts from
PHASE = ["aim"]
SWIPE_PATH = [(45, (-0.97, 0.04)), (48, (-0.88, -0.33)), (51, (-0.38, -0.75)), (53, (0.0, -0.75))]
BULGES = [0.0, 0.15, 0.3, 0.45, 0.6, 0.8, 1.0, 1.25, 1.5]


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arm", type=int, required=True, choices=[2])
    p.add_argument("--phase", required=True, choices=["rise", "aim", "return"])
    p.add_argument("--target-x", type=float, default=None)
    p.add_argument("--target-dist", type=float, default=None)
    p.add_argument("--margin", type=float, default=0.03)
    p.add_argument("--others-dir", type=Path, required=True, help="folder with bodhi_arm_j_loop.blend (other arms)")
    p.add_argument("--loop-reports", type=Path, required=True, help="folder with M3.2_long_loop_j.json or M3.2_loop_j.json")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--bake-fps", type=int, default=120, help="keys per second of the exported action (games draw 60-144 fps)")
    p.add_argument("--hand-poses", type=Path, default=None,
                   help="hand_poses.json (from export_hand_poses.py): the fist and open-palm finger poses")
    a = p.parse_args(argv)
    for k in ("others_dir", "loop_reports", "out", "report"):
        setattr(a, k, getattr(a, k).resolve())
    return a


def smoothstep(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)


EASE = {"inout": smoothstep, "in": lambda u: u * u, "out": lambda u: 1 - (1 - u) ** 2, "linear": lambda u: u}


def catmull(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)


def bezier_pts(p0, p1, p2, p3, n=120):
    out = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        out.append(p0 * u ** 3 + p1 * 3 * u * u * t + p2 * 3 * u * t * t + p3 * t ** 3)
    return out


class Poly:
    def __init__(self, pts):
        self.p = pts
        self.s = [0.0]
        for a, b in zip(pts, pts[1:]):
            self.s.append(self.s[-1] + (b - a).length)
        self.length = self.s[-1]

    def at(self, d):
        if d <= 0:
            t = (self.p[1] - self.p[0]).normalized()
            return self.p[0] + t * d
        if d >= self.length:
            t = (self.p[-1] - self.p[-2]).normalized()
            return self.p[-1] + t * (d - self.length)
        lo, hi = 0, len(self.s) - 1
        while hi - lo > 1:
            m = (lo + hi) // 2
            if self.s[m] <= d:
                lo = m
            else:
                hi = m
        u = (d - self.s[lo]) / max(1e-12, self.s[hi] - self.s[lo])
        return self.p[lo].lerp(self.p[hi], u)


def frame_quat(forward, normal, side):
    y = forward.normalized()
    n = normal - y * normal.dot(y)
    z = n.normalized() * side
    x = y.cross(z)
    return Matrix((x, y, z)).transposed().to_quaternion()


def loop_report(dirp, j):
    for name in (f"M3.2_long_loop_{j}.json", f"M3.2_loop_{j}.json"):
        f = dirp / name
        if f.exists():
            return json.loads(f.read_text(encoding="utf-8"))
    return {}


def spread_euler(info):
    v = [0.0, 0.0, 0.0]
    rs = info.get("rest_spread") or {}
    if rs.get("axis"):
        v["XYZ".index(rs["axis"])] = math.radians(rs["deg"])
    return Euler(v)


def add_view_mask(mesh, rig):
    """Geometry-nodes mask after the armature: delete points with arm_s >= rig nexus_limit (driven), so
    the viewport and any render hide the arm behind the nexus."""
    if any(m.type == "NODES" and m.name == "nexus_mask" for m in mesh.modifiers):
        return
    ng = bpy.data.node_groups.new(f"nexus_mask_{mesh.name}", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    n = ng.nodes
    gi, go = n.new("NodeGroupInput"), n.new("NodeGroupOutput")
    attr = n.new("GeometryNodeInputNamedAttribute")
    attr.data_type = "FLOAT"
    attr.inputs["Name"].default_value = "arm_s"
    val = n.new("ShaderNodeValue")
    val.name = "nexus_limit"
    cmp_ = n.new("FunctionNodeCompare")
    cmp_.data_type = "FLOAT"
    cmp_.operation = "GREATER_EQUAL"
    dele = n.new("GeometryNodeDeleteGeometry")
    dele.domain = "POINT"
    ng.links.new(attr.outputs["Attribute"], cmp_.inputs["A"])
    ng.links.new(val.outputs[0], cmp_.inputs["B"])
    ng.links.new(gi.outputs[0], dele.inputs["Geometry"])
    ng.links.new(cmp_.outputs["Result"], dele.inputs["Selection"])
    ng.links.new(dele.outputs["Geometry"], go.inputs[0])
    fc = val.outputs[0].driver_add("default_value")
    var = fc.driver.variables.new()
    var.name = "lim"
    var.type = "SINGLE_PROP"
    var.targets[0].id = rig
    var.targets[0].data_path = '["nexus_limit"]'
    fc.driver.expression = "lim"
    mod = mesh.modifiers.new("nexus_mask", "NODES")
    mod.node_group = ng


class Chain:
    """The arm's bone chain, root to palm, with rest joints and FK."""

    def __init__(self, rig, mesh):
        self.rig, self.mesh = rig, mesh
        bones = rig.data.bones
        root = next(b for b in bones if b.parent is None)
        self.chain, b = [], root
        while b.name != "palm":
            self.chain.append(b.name)
            b = b.children[0]
        self.order, queue = [], [root]
        while queue:
            b = queue.pop(0)
            self.order.append(b.name)
            queue.extend(b.children)
        self.parent = {b.name: (b.parent.name if b.parent else None) for b in bones}
        self.rest_rel = {b.name: (b.parent.matrix_local.inverted() @ b.matrix_local if b.parent else b.matrix_local.copy())
                         for b in bones}
        self.local_rest = {b.name: b.matrix_local.copy() for b in bones}
        self.length = {b.name: b.length for b in bones}
        self.tags = hand_tags(rig)
        self.radii = capsule_radii(rig, mesh, [b.name for b in bones], 0.75)
        self.radii_max = capsule_radii(rig, mesh, [b.name for b in bones], 1.0)  # encloses the skin

    def fk(self, local):
        pose = {}
        for n in self.order:
            loc, rot = local.get(n, (Vector(), Euler()))
            m = Matrix.Translation(loc) @ rot.to_matrix().to_4x4()
            par = self.parent[n]
            pose[n] = (pose[par] @ self.rest_rel[n] if par else self.rest_rel[n]) @ m
        return pose

    def capsules(self, pose, skip=()):
        mw = self.rig.matrix_world
        out = []
        for n in self.order:
            if n in skip:
                continue
            m = mw @ pose[n]
            out.append((n, m.translation.copy(), m @ Vector((0, self.length[n], 0)), self.radii[n]))
        return out


def main():
    args = parse_args()
    k = args.arm
    scene = bpy.context.scene
    rig = bpy.data.objects[f"Armature {k}"]
    mesh = bpy.data.objects[f"bodhi_arm_{k}"]
    # The solve places each joint on the path and keys a small translation per bone (a chord along the
    # curve is a little shorter than the bone). Connected bones ignore pose translation, which dropped it and
    # left a millimetre-scale wobble that repeats each time the chain slides one bone length. Disconnect the
    # chain (heads stay where they are; nothing changes at rest).
    if any(b.use_connect for b in rig.data.bones):
        for o in bpy.context.view_layer.objects:
            o.select_set(False)
        rig.hide_set(False)
        rig.select_set(True)
        bpy.context.view_layer.objects.active = rig
        bpy.ops.object.mode_set(mode="EDIT")
        for eb in rig.data.edit_bones:
            eb.use_connect = False
        bpy.ops.object.mode_set(mode="OBJECT")
        print(f"[{'slam' if 'slam' in __file__ else 'swipe'}] arm {k}: chain bones disconnected (pose translations take effect)")
    body = bpy.data.objects.get("bodhi_body")
    if body is None:
        raise SystemExit("[laser] the long arm file has no bodhi_body in its context")
    mw = rig.matrix_world
    A = mw.inverted()
    A3 = A.to_3x3()
    C = Chain(rig, mesh)
    # Authored finger poses (fist, open palm), as local rotations from rest.
    HP = None
    if args.hand_poses:
        raw = json.loads(args.hand_poses.read_text())[str(k)]
        HP = {pose: {n: Euler(v).to_quaternion() for n, v in raw[pose].items()} for pose in raw}
        if "point" not in HP:
            raise SystemExit("[laser] hand_poses.json has no point pose for this arm (hand_poses.blend frame 30)")
        print(f"[laser] hand poses from {args.hand_poses.name}: {len(HP['fist'])} finger bones")
    # Palm skin: the vertices weighted mostly to the palm, in the palm bone's rest frame.
    pbone = rig.data.bones["palm"]
    p_inv = pbone.matrix_local.inverted() @ A @ mesh.matrix_world
    gpalm = mesh.vertex_groups["palm"].index
    PALM_SKIN = [p_inv @ v.co for v in mesh.data.vertices
                 if v.groups and max(v.groups, key=lambda g: g.weight).group == gpalm]
    info = loop_report(args.loop_reports, k)
    start = info.get("sway_start_bone")
    spread = spread_euler(info)

    # Body and ground.
    BV = [body.matrix_world @ v.co for v in body.data.vertices]
    tree = BVHTree.FromPolygons(BV, [tuple(p.vertices) for p in body.data.polygons])
    lo = Vector([min(c) for c in zip(*BV)])
    hi = Vector([max(c) for c in zip(*BV)])
    depth, front_y, ground, top, cx = hi.y - lo.y, lo.y, lo.z, hi.z, 0.5 * (lo.x + hi.x)

    # Rest pose (idle rest: spread at the sway start bone), rest joints (armature space).
    rest_local = {start: (Vector(), spread.copy())} if start else {}
    rest_pose = C.fk(rest_local)
    joints = [rest_pose[n].translation.copy() for n in C.chain] + [rest_pose["palm"].translation.copy()]
    seg = [(b - a).length for a, b in zip(joints, joints[1:])]
    c_from_hand = [sum(seg[i:]) for i in range(len(joints))]  # chain distance from palm head to joint i

    # Nexus on the rest chain, and the hidden route behind it.
    N_world = Vector(json.loads((args.loop_reports / f"M3.2_long_arm_{k}.json").read_text())["nexus"]) \
        if (args.loop_reports / f"M3.2_long_arm_{k}.json").exists() else None
    if N_world is None:
        raise SystemExit("[laser] need M3.2_long_arm_K.json (from build_long_arm.py) for the nexus point")
    Na = A @ N_world
    best = (float("inf"), 0, 0.0)
    for i in range(len(joints) - 1):
        a, b = joints[i], joints[i + 1]
        ab = b - a
        t = max(0.0, min(1.0, (Na - a).dot(ab) / max(1e-12, ab.length_squared)))
        d = (a + ab * t - Na).length
        if d < best[0]:
            best = (d, i, t)
    _, ni, nt = best
    Np = joints[ni].lerp(joints[ni + 1], nt)
    c_N = c_from_hand[ni + 1] + (joints[ni + 1] - Np).length
    hidden = Poly([Np] + [joints[i] for i in range(ni, -1, -1)])
    T0 = (joints[ni + 1] - joints[ni]).normalized()
    limit_rest = rig["nexus_limit"]
    max_feed = hidden.length - 0.05
    print(f"[laser] arm {k}: visible length at rest {c_N:.3f}; hidden length {hidden.length:.3f}; nexus off chain {best[0]:.3f}")

    def path_point(q, vis):
        return vis.at(q) if q >= 0 else hidden.at(-q)

    # Other arms at their rest pose, as capsules.
    others = {}
    for j in ARM_ORDER:
        if j == k:
            continue
        f = args.others_dir / f"bodhi_arm_{j}_loop.blend"
        with bpy.data.libraries.load(str(f), link=False) as (src, dst):
            dst.objects = [f"Armature {j}", f"bodhi_arm_{j}"]
        orig, omesh = dst.objects[0], dst.objects[1]
        ctx = bpy.data.collections.get("slam_others") or bpy.data.collections.new("slam_others")
        if ctx.name not in scene.collection.children:
            scene.collection.children.link(ctx)
        ctx.objects.link(orig)
        ctx.objects.link(omesh)
        if orig.animation_data:
            orig.animation_data.action = None
        bpy.context.view_layer.update()
        oinfo = loop_report(args.loop_reports, j)
        ostart = oinfo.get("sway_start_bone")
        for pb in orig.pose.bones:
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = (0, 0, 0)
            pb.location = (0, 0, 0)
        if ostart:
            orig.pose.bones[ostart].rotation_euler = spread_euler(oinfo)
        OC = Chain(orig, omesh)
        opose = OC.fk({ostart: (Vector(), spread_euler(oinfo))} if ostart else {})
        lim_o = orig.get("nexus_limit")
        # Only the other arm's bones that sit well past its nexus (its hidden length and the stretch
        # where it leaves the back are not obstacles).
        oskip = set()
        attr = omesh.data.attributes.get("arm_s")
        if attr is not None and lim_o is not None:
            vals = [d.value for d in attr.data]
            gname = {vg.index: vg.name for vg in omesh.vertex_groups}
            per = {}
            for v in omesh.data.vertices:
                if v.groups:
                    per.setdefault(gname[max(v.groups, key=lambda x: x.weight).group], []).append(vals[v.index])
            oskip = {n for n, vs in per.items() if sum(vs) / len(vs) > lim_o - 0.25}
        caps_o = OC.capsules(opose, skip=oskip)
        # All five arms leave the same point: ignore other-arm bones within 0.4 of the nexus.
        others[j] = [c for c in caps_o if ((c[1] + c[2]) * 0.5 - N_world).length > 0.4]
        if "nexus_limit" in orig.keys():
            add_view_mask(omesh, orig)

    # Directions (armature space).
    up = (A3 @ Vector((0, 0, 1))).normalized()
    back = (A3 @ Vector((0, 1, 0))).normalized()
    down = -up
    R0 = joints[-1].copy()
    rw = mw @ R0
    side_x = 0.0 if abs(rw.x - cx) < 0.05 * depth else math.copysign(1.0, rw.x - cx)
    out = A3 @ Vector((side_x, 0, 0))
    tx, td = TARGETS[k]  # (the slam's target; only fwd below uses it)
    tx = args.target_x if args.target_x is not None else tx
    td = args.target_dist if args.target_dist is not None else td
    if not 0 < td <= MAX_DIST:
        raise SystemExit(f"[laser] target distance {td} depths outside (0, {MAX_DIST}]")
    target = Vector((cx + tx * depth, front_y - td * depth, ground))
    fwd_w = Vector((target.x - cx, target.y - 0.5 * (lo.y + hi.y), 0)).normalized()
    fwd = (A3 @ fwd_w).normalized()
    palm_len, palm_r = C.length["palm"], C.radii["palm"]
    wrist_contact = A @ (target - fwd_w * palm_len * 0.5 + Vector((0, 0, palm_r * 1.4)))

    # Palm side: the side the fingers close toward.
    mid0 = next(n for n, t in C.tags.items() if t == "f2_0")
    mid2 = next(n for n, t in C.tags.items() if t == "f2_2")
    a_ = C.fk(rest_local)[mid2] @ Vector((0, C.length[mid2], 0))
    bent = dict(rest_local)
    bent[mid0] = (Vector(), Euler((math.radians(20), 0, 0)))
    b_ = C.fk(bent)[mid2] @ Vector((0, C.length[mid2], 0))
    side = 1.0 if (b_ - a_).dot(rest_pose["palm"].to_3x3() @ Vector((0, 0, 1))) >= 0 else -1.0

    q_rest = rest_pose["palm"].to_quaternion()
    lat = up.cross(fwd).normalized()
    q_wind = Quaternion(lat, math.radians(-50)) @ q_rest
    q_apex = frame_quat(fwd + down * 0.6, fwd + down, side)
    q_contact = frame_quat(fwd, down, side)
    # Lay the palm flat: tilt it (pitch about the lateral axis, roll about forward) until the lowest skin at
    # the heel, the knuckle end and both sides sits at one height, so the whole palm meets the ground.
    def fit_flat(skin, q0):
        """Tilt q0 (pitch about the lateral axis, roll about forward) so the lowest skin at the heel, the
        knuckle end and both sides sits at one height: the whole palm meets the ground."""
        ys = sorted(p_.y for p_ in skin)
        xs = sorted(p_.x for p_ in skin)
        y_lo, y_hi = ys[len(ys) // 4], ys[-len(ys) // 4]
        x_lo, x_hi = xs[len(xs) // 6], xs[-len(xs) // 6]
        zones = [z for z in ([p_ for p_ in skin if p_.y < y_lo], [p_ for p_ in skin if p_.y > y_hi],
                             [p_ for p_ in skin if p_.x < x_lo], [p_ for p_ in skin if p_.x > x_hi]) if z]

        def flatness(q):
            m3 = q.to_matrix()
            mins = [min((m3 @ p_).dot(up) for p_ in z) for z in zones]
            return max(mins) - min(mins)

        best_q, best_c = q0, flatness(q0)
        start = best_c
        for pitch in range(-30, 31, 2):
            for roll in range(-30, 31, 2):
                q = Quaternion(lat, math.radians(pitch)) @ Quaternion(fwd, math.radians(roll)) @ q0
                c = flatness(q) + 0.0002 * (abs(pitch) + abs(roll))
                if c < best_c:
                    best_q, best_c = q, c
        for _ in range(3):
            base_q = best_q
            for dp in (-1, -0.5, 0, 0.5, 1):
                for dr in (-1, -0.5, 0, 0.5, 1):
                    q = Quaternion(lat, math.radians(dp)) @ Quaternion(fwd, math.radians(dr)) @ base_q
                    c = flatness(q)
                    if c < best_c:
                        best_q, best_c = q, c
        return best_q, start, flatness(best_q)

    q_contact, f0_, f1_ = fit_flat(PALM_SKIN, q_contact)
    print(f"[laser] palm laid flat: skin height spread {f0_ * 100:.1f} cm -> {f1_ * 100:.1f} cm")
    q_ret = q_rest.slerp(q_apex, 0.5)

    D = depth
    ow = 2.0 if out.length > 0 else 1.0  # outer arms keep further out, away from their neighbour
    wind = R0 + back * 0.45 * D + up * 0.35 * D + out * 0.2 * ow * D
    mid = (R0 + wrist_contact) * 0.5
    top_h = (A @ Vector((cx, front_y, top))).dot(up)
    apex = mid + up * (max(R0.dot(up), top_h) + 0.6 * D - mid.dot(up)) + out * 0.35 * ow * D + back * 0.1 * D
    pre = wrist_contact + up * 0.45 * D + back * 0.12 * D
    bounce = wrist_contact + up * 0.1 * D
    ret = apex.lerp(R0, 0.35) + out * 0.15 * (ow - 1.0) * D
    # End tangent (direction the arm arrives into the hand) per beat.
    e_rest = (joints[-1] - joints[-2]).normalized()
    e_wind = (up * 0.6 + back * 0.6 + out * 0.2).normalized()
    e_apex = (fwd * 0.8 + up * 0.3).normalized()
    e_slam = (down + fwd * 0.35).normalized()
    global TOTAL, SWEEP
    PHASE[0] = args.phase
    mirror = 1.0
    # Game scale, as main.ts does it: the figure's visible top (body and the arms out of their nexus, at
    # rest) reaches GAME_TOP metres; Bodhi's centre is the centre of that box.
    vis = list(BV)
    for ob in [mesh] + [o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("bodhi_arm_") and o is not mesh]:
        at_ = ob.data.attributes.get("arm_s")
        par = ob.find_armature()
        lim_ = par.get("nexus_limit") if par else None
        if at_ is None or lim_ is None:
            continue
        vals_ = [d_.value for d_ in at_.data]
        mwo = ob.matrix_world
        vis += [mwo @ v_.co for v_, s_ in zip(ob.data.vertices, vals_) if s_ < lim_]
    blo = Vector([min(c_) for c_ in zip(*vis)])
    bhi = Vector([max(c_) for c_ in zip(*vis)])
    SCALE = GAME_TOP / (bhi.z - ground)
    bcx, bcy = 0.5 * (blo.x + bhi.x), 0.5 * (blo.y + bhi.y)
    print(f"[laser] game scale {SCALE:.3f} m per unit (figure top {bhi.z - ground:.3f}); centre ({bcx:.3f}, {bcy:.3f})")

    def target_w(yaw_deg, dist_m):
        a_ = math.radians(yaw_deg)
        return Vector((bcx + math.sin(a_) * dist_m / SCALE, bcy - math.cos(a_) * dist_m / SCALE, ground + AIM_HEIGHT / SCALE))

    # The point pose: the index fingertip and its direction in the palm's frame.
    from copy_hand_pose import fingers as _fingers
    index_chain = _fingers(rig)[0][1]
    TIP = index_chain[-1].name
    pt_local = dict(rest_local)
    for n_, q_ in HP["point"].items():
        pt_local[n_] = (Vector(), q_.to_euler("XYZ"))
    fkp = C.fk(pt_local)
    Mp_inv = fkp["palm"].inverted()
    tip_m = Mp_inv @ fkp[TIP]
    t_p = tip_m @ Vector((0, C.length[TIP], 0))
    # Aim along the whole finger: from the index knuckle (its first bone's head) to the fingertip.
    KNUCKLE = index_chain[0].name
    k_p = (Mp_inv @ fkp[KNUCKLE]).translation
    d_p = (t_p - k_p).normalized()
    n_p = Vector((0, 0, 1))  # palm side
    print(f"[laser] fingertip bone {TIP}: {t_p.length:.3f} from the palm head")

    def basis(a_, b_):
        x_ = a_.normalized()
        y_ = (b_ - x_ * b_.dot(x_)).normalized()
        return Matrix((x_, y_, x_.cross(y_))).transposed()

    top_w = hi.z
    H_base = Vector((cx, 0.5 * (lo.y + hi.y) - 0.2 * D, top_w + 0.35 * D))

    def aim_pose(T_w):
        """Hand over the head, leaning a little toward the target; palm turned so the index finger points at it
        (palm side down); forearm coming over the top into the hand."""
        u_h = Vector((T_w.x - H_base.x, T_w.y - H_base.y, 0))
        u_h = u_h.normalized() if u_h.length > 1e-6 else Vector((0, -1, 0))
        H_w = H_base + u_h * (0.22 * D)
        R_w = Matrix.Identity(3)
        for _ in range(4):
            tip_w = H_w + R_w @ t_p
            dir_w = (T_w - tip_w).normalized()
            n_t = Vector((0, 0, -1)) - dir_w * (-dir_w.z)
            if n_t.length < 1e-4:
                n_t = u_h.copy()
            R_w = basis(dir_w, n_t) @ basis(d_p, n_p).transposed()
        e_w = (u_h * 0.55 + Vector((0, 0, -0.45)) + dir_w * 0.3).normalized()
        return A @ H_w, (A3 @ e_w).normalized(), (A3 @ R_w).to_quaternion(), dir_w, H_w + R_w @ t_p

    AIMS = []
    for dist_ in AIM_DISTS:
        for yaw_ in AIM_YAWS:
            H_a, e_a, q_a, dir_a, tip_a = aim_pose(target_w(yaw_, dist_))
            AIMS.append((yaw_, dist_, H_a, e_a, q_a))
    Hc, ec, qc, _, _ = aim_pose(target_w(*CENTRE_AIM))
    over = Hc + up * 0.3 * D + back * 0.25 * D
    lift = R0 + up * 0.2 * D + back * 0.1 * D
    e_over = (up * 0.25 + fwd * 0.75).normalized()
    q_mid = q_rest.slerp(qc, 0.6)

    if args.phase == "aim":
        TOTAL = len(AIMS)
        SWEEP = range(1, TOTAL + 1)
    elif args.phase == "rise":
        TOTAL = 30
        SWEEP = range(27, 31)
    else:
        TOTAL = 36
        SWEEP = range(1, 5)

    def make_keys(_=None):
        # Hermite keys: frame, hand, end tangent, palm rotation, (unused), tangent scale, shape weight.
        if args.phase == "rise":
            # One move: the arm sets off at once, the hand turning toward its aim on the way over the top.
            return [
                (1, R0, e_rest, q_rest, 0.0, 0.0, 0.0),
                (10, lift, e_rest, q_rest.slerp(qc, 0.35), 0.0, 0.9, 0.55),
                (20, over, e_over, q_rest.slerp(qc, 0.8), 0.0, 0.8, 0.95),
                (30, Hc, ec, qc, 0.0, 0.0, 1.0),
            ]
        if args.phase == "return":
            return [
                (1, Hc, ec, qc, 0.0, 0.0, 1.0),
                (10, over, e_over, q_mid, 0.0, 0.7, 0.95),
                (22, lift, e_rest, q_rest.slerp(q_mid, 0.3), 0.0, 0.8, 0.5),
                (32, R0, e_rest, q_rest, 0.0, 0.0, 0.0),
            ]
        return [(i_ + 1, a_[2], a_[3], a_[4], 0.0, 0.0, 1.0) for i_, a_ in enumerate(AIMS)]

    SWEEP_H = [0.0]
    keys = make_keys(SWEEP_H[0])

    def _tangent(vals, i_, scale):
        if scale == 0.0 or i_ == 0 or i_ == len(keys) - 1:
            return vals[i_] * 0.0
        return (vals[i_ + 1] - vals[i_ - 1]) * (scale / (keys[i_ + 1][0] - keys[i_ - 1][0]))

    def _herm(vals, j_, u, dt):
        m0 = _tangent(vals, j_ - 1, keys[j_ - 1][5])
        m1 = _tangent(vals, j_, keys[j_][5])
        u2, u3 = u * u, u * u * u
        return (vals[j_ - 1] * (2 * u3 - 3 * u2 + 1) + m0 * (dt * (u3 - 2 * u2 + u)) +
                vals[j_] * (-2 * u3 + 3 * u2) + m1 * (dt * (u3 - u2)))

    def sample_raw(f):
        """Hand, forearm direction, palm rotation and shape weight at frame f (C1 in time: no stops)."""
        if PHASE[0] == "aim":
            kk = keys[max(0, min(len(keys) - 1, int(round(f)) - 1))]
            return kk[1].copy(), kk[2].copy(), kk[3].copy(), 0.0, kk[6]
        if f <= keys[0][0] or f >= keys[-1][0]:
            kk = keys[0] if f <= keys[0][0] else keys[-1]
            return kk[1].copy(), kk[2].copy(), kk[3].copy(), 0.0, kk[6]
        j_ = next(i_ for i_ in range(1, len(keys)) if f <= keys[i_][0])
        f0, f1 = keys[j_ - 1][0], keys[j_][0]
        u = (f - f0) / (f1 - f0)
        dt = f1 - f0
        pos = _herm([kk[1] for kk in keys], j_, u, dt)
        e = _herm([kk[2] for kk in keys], j_, u, dt).normalized()
        qs = [kk[3].copy() for kk in keys]
        for i_ in range(1, len(qs)):
            if qs[i_ - 1].dot(qs[i_]) < 0:
                qs[i_].negate()
        qv = _herm([Vector(q_[:]) for q_ in qs], j_, u, dt).normalized()
        q = Quaternion(qv)
        wsh = max(0.0, min(1.0, _herm([Vector((kk[6], 0, 0)) for kk in keys], j_, u, dt).x))
        return pos, e, q, 0.0, wsh

    LAGC = {}

    def lagged_hand(f):
        """The hand's path through a critically damped follower (about 2.5 frames behind): where the arm
        'thinks' the hand is. The arm bends toward it, so it trails the hand like a rope and whips through."""
        sig = tuple(round(kk[1].x, 6) + round(kk[1].z, 6) for kk in keys)
        if LAGC.get("sig") != sig:
            LAGC.clear()
            LAGC["sig"] = sig
            w0 = 2.0 / 2.5
            x = sample_raw(1)[0]
            v = Vector((0, 0, 0))
            seq = {}
            for ff in range(1, TOTAL + 2):
                target = sample_raw(ff)[0]
                for _ in range(4):  # substeps
                    acc = (target - x) * (w0 * w0) - v * (2 * w0)
                    v = v + acc * 0.25
                    x = x + v * 0.25
                seq[ff] = x.copy()
            LAGC["seq"] = seq
        i_ = max(1, min(TOTAL, int(f)))
        u_ = max(0.0, min(1.0, f - i_))
        return LAGC["seq"][i_].lerp(LAGC["seq"][i_ + 1], u_)

    def sample(f):
        return sample_raw(f)

    def lag_or_hand(f):
        return sample_raw(f)[0] if PHASE[0] == "aim" else lagged_hand(f)

    rest_vis = Poly([Np] + joints[ni + 1:])

    BASE = min(float(os.environ.get('SWIPE_BASE', 0.05)), rest_vis.length * 0.6)  # the arm keeps its rest line for this far past the nexus
    base_pts = [rest_vis.at(BASE * i / 20) for i in range(21)]
    P1 = base_pts[-1]
    T1 = (rest_vis.at(BASE + 0.01) - rest_vis.at(BASE - 0.01)).normalized()

    SW = max(0.35, 2.5 * seg[-1])

    CUR_F = [0]

    def straight_weight(f):
        """The forearm lines up with e in the aim (and into it, out of it)."""
        if PHASE[0] == "aim":
            return 1.0
        if PHASE[0] == "rise":
            return smoothstep((f - 20) / 9.0)
        return 1.0 - smoothstep((f - 1) / 9.0)

    def straight_end(pts, H, e):
        """Outer arms: ease the last stretch onto a straight line along e, so the forearm lines up with
        the hand's approach and the wrist doesn't bend sideways (their loop swings out to clear the neighbour)."""
        kf = straight_weight(CUR_F[0])
        if kf <= 0:
            return pts
        tmp = Poly(pts)
        L_ = tmp.length
        res = []
        for p_, s_ in zip(pts, tmp.s):
            u_ = (s_ - (L_ - SW)) / (SW * 0.6)
            if u_ <= 0:
                res.append(p_)
                continue
            w_ = smoothstep(min(1.0, u_)) * kf
            res.append(p_.lerp(H - e * (L_ - s_), w_))
        return res

    def wave_amp(f):
        """A slow wave down the arm while it moves; none in the held aim poses (the game adds the sway)."""
        if PHASE[0] == "aim":
            return 0.0
        if PHASE[0] == "rise":  # fades out into the held centre aim pose (the seam with the aim poses)
            return 1.0 - smoothstep((f - 18) / 11.0)
        return smoothstep((f - 2) / 10.0)

    def wave(pts, f):
        """Travelling wave toward the hand, zero at both ends (the nexus and the hand stay put)."""
        tmp = Poly(pts)
        L_ = tmp.length
        amp = WAVE_A * wave_amp(f)
        if amp <= 0 or L_ < 0.3:
            return pts
        res = []
        for i_, (p_, s_) in enumerate(zip(pts, tmp.s)):
            a_ = pts[max(0, i_ - 1)]
            b_ = pts[min(len(pts) - 1, i_ + 1)]
            t_ = (b_ - a_)
            if t_.length < 1e-9:
                res.append(p_)
                continue
            t_.normalize()
            n1 = t_.cross(up)
            if n1.length < 1e-6:
                n1 = t_.cross(fwd)
            n1.normalize()
            n2 = t_.cross(n1).normalized()
            env = max(0.0, math.sin(math.pi * s_ / L_)) ** 1.5
            ph = 2 * math.pi * (s_ / 0.85 - f / 34.0)
            res.append(p_ + (n1 * math.sin(ph) + n2 * 0.6 * math.cos(ph * 0.7 + 1.3)) * (amp * env))
        return res

    def visible_curve(H, e, bulge, wsh):
        chord = (H - P1).length
        if False:  # the laser arm arches up and over (no outward swing)
            lift1 = (out * 0.9 + up * 0.4 + back * 0.1).normalized() * bulge * D
            lift2 = (out * 0.7 + fwd * 0.5 + up * 0.3).normalized() * bulge * D
        else:
            lift1 = (up * 0.9 + back * 0.1).normalized() * bulge * D
            lift2 = (up * 0.6 + fwd * 0.6).normalized() * bulge * D
        drag = (lag_or_hand(CUR_F[0]) - H) * wave_amp(CUR_F[0])
        if drag.length > DRAG_MAX:
            drag = drag.normalized() * DRAG_MAX
        h1 = T1 * (H1 * chord) + lift1 + drag * 0.35
        h2 = -e * (H2 * chord) + lift2 + drag * DRAG
        bz = straight_end(base_pts + bezier_pts(P1, P1 + h1, H + h2, H)[1:], H, e)
        bz = wave(bz, CUR_F[0])
        if wsh >= 1.0:
            return Poly(bz)
        # Blend with the arm's rest shape (moved so its end follows the hand), by arc fraction.
        trial = Poly(bz)
        mixed = []
        for i in range(len(bz)):
            t = trial.s[i] / trial.length
            r = rest_vis.at(t * rest_vis.length) + (H - R0) * t
            mixed.append(r.lerp(bz[i], wsh))
        return Poly(mixed)

    # Fingers flat on the ground: keep each finger's direction from the palm (base to tip, as posed), lay it
    # horizontal, straighten every joint along it, tipped down only enough for the fingertip to touch.
    FING = {}
    for n_, t_ in C.tags.items():
        if t_.startswith("f"):
            fi_, jn_ = (int(x) for x in t_[1:].split("_"))
            FING.setdefault(fi_, {})[jn_] = n_
    mw3 = mw.to_3x3()
    floor_w = ground + 0.005

    def flatten_fingers(local, pose, w, prev):
        for fi_, segs in FING.items():
            names = [segs[j] for j in sorted(segs)]
            head = pose[names[0]].translation
            tip = pose[names[-1]] @ Vector((0, C.length[names[-1]], 0))
            d = tip - head
            d_h = d - up * d.dot(up)
            if d_h.length < 1e-6:
                continue
            d_h.normalize()
            flen = sum(C.length[n_] for n_ in names)
            r_tip = C.radii[names[-1]]
            drop = (mw @ head).z - r_tip - floor_w
            sin_t = max(0.0, min(0.5, drop / flen))
            d_flat = (d_h * math.sqrt(1 - sin_t * sin_t) - up * sin_t).normalized()
            for n_ in names:
                par = C.parent[n_]
                base = pose[par] @ C.rest_rel[n_]
                cur = base @ (local[n_][1].to_matrix().to_4x4())
                y_cur = (cur.to_3x3() @ Vector((0, 1, 0))).normalized()
                q = y_cur.rotation_difference(d_flat)
                q = Quaternion().slerp(q, w)
                rot = q.to_matrix() @ cur.to_3x3()
                eul = (base.to_3x3().inverted() @ rot).to_euler("XYZ", prev.get(n_, Euler()))
                local[n_] = (Vector(), eul)
                pose[n_] = base @ eul.to_matrix().to_4x4()


    LIFTED = {}  # last lift angle per finger (degrees), for the report
    EXTRA = {}  # per finger: extra lift for skin the capsules miss (from the deformed mesh at contact)

    def finger_low(names, pose):
        # Points a knuckle turn can lift: each segment's far half and tip (not the knuckle itself, which turns
        # in place). The knuckle segment's skin near the palm counts as palm (see palm_low).
        low = float("inf")
        for j_, n_ in enumerate(names):
            m_ = mw @ pose[n_]
            r_ = C.radii_max[n_] if j_ > 0 else C.radii[n_]
            for u_ in ((0.5, 1.0) if j_ == 0 else (0.0, 0.5, 1.0)):
                low = min(low, (m_ @ Vector((0, C.length[n_] * u_, 0))).z - r_)
        return low - EXTRA.get(names[0], 0.0)

    def refk(names, local, pose):
        for n_ in names:
            par = C.parent[n_]
            pose[n_] = pose[par] @ C.rest_rel[n_] @ local[n_][1].to_matrix().to_4x4()

    def lift_fingers(local, pose, prev):
        """A posed finger that would dip below the ground turns up at its knuckle just enough to touch it."""
        floor_g = ground + 0.002
        for fi_, segs in FING.items():
            names = [segs[j] for j in sorted(segs)]
            if finger_low(names, pose) >= floor_g:
                continue
            k0 = names[0]
            base = pose[C.parent[k0]] @ C.rest_rel[k0]
            cur = pose[k0].to_3x3()
            head = pose[k0].translation
            tip = pose[names[-1]] @ Vector((0, C.length[names[-1]], 0))
            axis = (tip - head).cross(up)
            if axis.length < 1e-6:
                continue
            axis.normalize()
            orig = local[k0]
            lo, hi = 0.0, math.radians(80)
            for _ in range(14):
                ang = 0.5 * (lo + hi)
                rot = Quaternion(axis, ang).to_matrix() @ cur
                local[k0] = (Vector(), (base.to_3x3().inverted() @ rot).to_euler("XYZ", prev.get(k0, orig[1])))
                refk(names, local, pose)
                if finger_low(names, pose) < floor_g:
                    lo = ang
                else:
                    hi = ang
            LIFTED[names[0]] = math.degrees(hi)
            rot = Quaternion(axis, hi).to_matrix() @ cur
            local[k0] = (Vector(), (base.to_3x3().inverted() @ rot).to_euler("XYZ", prev.get(k0, orig[1])))
            refk(names, local, pose)

    PUSH = [0.0] * (TOTAL + 2)   # per-frame push of the hand away from the neighbour arm (metres)
    push_dir = (out + up * 0.5).normalized() if out.length > 0 else up.copy()

    def finger_open(f, fi_, jn_):
        """Point-pose weight for finger fi_, joint jn_: the hand closes into the point while rising (the
        index straightening a little ahead of the others), holds it in the aim, relaxes on the way back."""
        lag_ = (0.0 if fi_ == 1 else 2.0 + fi_ * 1.0) + jn_ * 1.2
        if PHASE[0] == "aim":
            return 1.0
        if PHASE[0] == "rise":  # closes into the point in the first half of the arc, on the way
            return smoothstep((f - 2 - lag_) / 12.0)
        return 1.0 - smoothstep((f - 6 - lag_) / 16.0)

    def solve(f, bulge, prev, push=None):
        CUR_F[0] = f
        H, e, q_palm, curl, wsh = sample(f)
        H = H + push_dir * (PUSH[f] if push is None else push)
        vis = visible_curve(H, e, bulge * wsh, wsh)
        L = vis.length
        feed = L - c_N
        Jq = [L - c for c in c_from_hand]
        J = [path_point(q, vis) for q in Jq]
        local, pose = {}, {}
        for n in C.order:
            par = C.parent[n]
            base = pose[par] @ C.rest_rel[n] if par else C.rest_rel[n]
            if n in C.chain or n == "palm":
                if n == "palm":
                    want = Matrix.Translation(J[-1]) @ q_palm.to_matrix().to_4x4()
                else:
                    i = C.chain.index(n)
                    d = J[i + 1] - J[i]
                    y_rest = C.local_rest[n].to_3x3() @ Vector((0, 1, 0))
                    rot = y_rest.rotation_difference(d.normalized()).to_matrix() @ C.local_rest[n].to_3x3()
                    want = Matrix.Translation(J[i]) @ rot.to_4x4()
                lm = base.inverted() @ want
                eul = lm.to_3x3().to_euler("XYZ", prev.get(n, Euler()))
                local[n] = (lm.translation.copy(), eul)
            elif n in C.tags and HP is not None and n in HP["fist"]:
                fi_, jn_ = (int(x) for x in C.tags[n][1:].split("_"))
                pose_q = HP["point"][n]
                wq = finger_open(f, fi_, jn_)
                ax_, an_ = pose_q.to_axis_angle()  # weight may pass 1 (the flick): scale the angle
                local[n] = (Vector(), Quaternion(ax_, an_ * wq).to_euler("XYZ", prev.get(n, Euler())))
            elif n in C.tags:
                jn = int(C.tags[n].split("_")[1])
                local[n] = (Vector(), Euler((math.radians(curl) * (1.0, 1.0, 0.8)[min(jn, 2)], 0, 0)))
            m = Matrix.Translation(local[n][0]) @ local[n][1].to_matrix().to_4x4() if n in local else Matrix.Identity(4)
            pose[n] = base @ m
        if HP is not None and LIFT_FINGERS:
            # Off for the swipe: the skim height is set from the deformed skin, and the capsule check
            # switching on and off frame to frame made a knuckle jump.
            lift_fingers(local, pose, prev)
        elif curl < 0:
            flatten_fingers(local, pose, min(1.0, -curl / 3.0), prev)
        hidden_bones = {n for i, n in enumerate(C.chain) if Jq[i + 1] <= 0.0}
        return local, pose, feed, hidden_bones, Jq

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

    Nw = N_world
    NEAR = 0.6  # within this of the nexus, arms may touch by up to 0.01 (all five leave this point)

    def near_n(h, t):
        return ((h + t) * 0.5 - Nw).length < NEAR

    def issues(pose, hidden_bones, Jq):
        caps = C.capsules(pose, skip=hidden_bones)
        near_nexus = {n for i, n in enumerate(C.chain) if Jq[i + 1] < 0.35}
        found = []
        for n, h, t, r in caps:
            if n in near_nexus:
                continue
            m = 0.0 if near_n(h, t) else args.margin
            for i in range(5):
                q = h.lerp(t, i / 4)
                if inside(q):
                    found.append(("body", n, "inside"))
                    break
                loc, _, _, d = tree.find_nearest(q, r + m) if m > 0 else (None, None, None, None)
                if loc is not None and d < r + m:
                    found.append(("body", n, round(d - r, 3)))
                    break
        for j, oc in others.items():
            for n, h, t, r in caps:
                if n in near_nexus:
                    continue
                for on, oh, ot, orr in oc:
                    m = -0.01 if (near_n(h, t) and near_n(oh, ot)) else args.margin
                    g = seg_seg_distance(h, t, oh, ot) - r - orr
                    if g < m:
                        found.append((f"arm{j}", n, on, round(g, 3)))
                        break
        low = min(min(h.z, t.z) - r for n, h, t, r in caps if n in C.tags or n == "palm") - ground
        return found, low

    # Set the hand on the ground: measure its lowest point at contact and lift the wrist to match.
    # The palm's skin, with the finger bases (the pads where fingers meet the palm: a knuckle turn can't
    # lift them).
    base_g = {mesh.vertex_groups[n_].index for n_, t_ in C.tags.items()
              if t_.endswith("_0") and n_ in mesh.vertex_groups}
    gname0 = {vg.index: vg.name for vg in mesh.vertex_groups}
    palm_vi = [v.index for v in mesh.data.vertices
               if v.groups and max(v.groups, key=lambda g: g.weight).group in base_g | {gpalm}]

    def palm_low(local):
        """Lowest palm skin above the ground, on the deformed mesh (the wrist bend pulls the heel down)."""
        if rig.animation_data:
            rig.animation_data.action = None
        for pb in rig.pose.bones:
            pb.rotation_mode = "XYZ"
            loc, eul = local.get(pb.name, (Vector(), Euler()))
            pb.location, pb.rotation_euler = loc, eul
        bpy.context.view_layer.update()
        ev = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
        me = ev.to_mesh()
        mwm = mesh.matrix_world
        low = min((mwm @ me.vertices[i].co).z for i in palm_vi) - ground
        ev.to_mesh_clear()
        return low

    if args.phase == "aim":
        worst_ = 0.0
        for i_, a_ in enumerate(AIMS):
            local_a, pose_a, _, _, _ = solve(i_ + 1, 0.0, {})
            m_ = mw @ pose_a[TIP]
            tip_w = m_ @ Vector((0, C.length[TIP], 0))
            dir_w = (tip_w - (mw @ pose_a[KNUCKLE]).translation).normalized()  # the finger's line
            err = math.degrees(dir_w.angle((target_w(a_[0], a_[1]) - tip_w).normalized()))
            worst_ = max(worst_, err)
        print(f"[laser] aim poses: {len(AIMS)}; the finger's line (knuckle to tip) points within {worst_:.1f} deg of its target")
    def phase_weight(f):
        """How much of the solved pose (vs the rest pose): eased out of rest when rising, into rest at the end
        of the return, always 1 in the aim."""
        if args.phase == "rise":
            return smoothstep((f - 1) / 5.0) if f < 6 else 1.0
        if args.phase == "return":
            return smoothstep((TOTAL - f) / 6.0) if f > TOTAL - 6 else 1.0
        return 1.0

    # Pass 1: per frame, the smallest hand push (then the lowest loop raise) that clears. No push while the
    # hand is on the ground (55-72), so it still lands on its target.
    PUSHES = [0.0, 0.03, 0.06, 0.1, 0.15, 0.2, 0.28, 0.36]
    LOCKED = SWEEP
    w = 0 if args.phase == "aim" else 6

    def smooth(vals):
        if w == 0:
            return list(vals)
        dil = [max(vals[max(1, i - w):min(TOTAL, i + w) + 1]) for i in range(TOTAL + 1)]
        return [0.0] + [sum(dil[max(1, i - w):min(TOTAL, i + w) + 1]) / len(range(max(1, i - w), min(TOTAL, i + w) + 1))
                        for i in range(1, TOTAL + 1)]

    def lock_fade(f):
        if f in LOCKED or f >= TOTAL - 8:
            return 0.0
        dist = min(abs(f - LOCKED[0]), abs(f - LOCKED[-1]), abs(TOTAL - 8 - f))
        return smoothstep(min(1.0, dist / 3.0))

    need = [0.0] * (TOTAL + 1)
    need_p = [0.0] * (TOTAL + 1)
    for rnd in range(3):
        prev = {}
        for f in range(1, TOTAL + 1):
            pushes = [PUSH[f]] if (f in LOCKED or f >= TOTAL - 8) else [max(PUSH[f], x) for x in PUSHES]
            done = False
            for pu in pushes:
                for bulge in BULGES:
                    local, pose, feed, hb, Jq = solve(f, bulge, prev, push=pu)
                    found, _ = issues(pose, hb, Jq)
                    if not found:
                        done = True
                        break
                if done:
                    break
            need[f] = max(need[f], bulge)
            need_p[f] = max(need_p[f], pu)
            prev = {n: v[1] for n, v in local.items()}
        sm = smooth(need)
        sp = smooth(need_p)
        for f in range(1, TOTAL + 1):
            PUSH[f] = sp[f] * lock_fade(f)
        # Verify the smoothed result; repeat with the leftover frames pushed harder.
        left = []
        prev = {}
        for f in range(1, TOTAL + 1):
            local, pose, feed, hb, Jq = solve(f, sm[f], prev)
            prev = {n: v[1] for n, v in local.items()}
            if issues(pose, hb, Jq)[0]:
                left.append(f)
        print(f"[laser] avoidance round {rnd + 1}: hand push up to {max(PUSH):.2f} m; frames still close: {left}")
        if not left:
            break
        for f in left:
            if f not in LOCKED and f < TOTAL - 8:
                need_p[f] = min(PUSHES[-1], need_p[f] + 0.06)

    # Pass 2: final poses, eased in and out of the rest pose, keyed with the nexus limit.
    rig.animation_data_create()
    action = bpy.data.actions.new(f"arm{k}_laser_{args.phase}")
    rig.animation_data.action = action
    prev = {}
    rows, problems, feeds = [], [], []
    for f in range(1, TOTAL + 1):
        local, pose, feed, hb, Jq = solve(f, sm[f], prev)
        prev = {n: v[1] for n, v in local.items()}
        wgt = phase_weight(f)
        final = {}
        for n in C.order:
            rl, re = rest_local.get(n, (Vector(), Euler()))
            sl, se = local.get(n, (Vector(), Euler()))
            qa_, qb_ = re.to_quaternion(), se.to_quaternion()
            if qa_.dot(qb_) < 0:
                qb_.negate()
            final[n] = (rl.lerp(sl, wgt), qa_.slerp(qb_, wgt).to_euler("XYZ", se))
        fpose = C.fk(final)
        feed_w = feed * wgt
        found, low = issues(fpose, hb, Jq)
        feeds.append(feed_w)
        rows.append({"frame": f, "raise": round(sm[f], 3), "feed": round(feed_w, 3), "hand_above_ground": round(low, 4),
                     "issues": found[:6]})
        if f == CONTACT:
            ya = (fpose[C.chain[-1]].to_3x3() @ Vector((0, 1, 0))).normalized()
            yb = (fpose["palm"].to_3x3() @ Vector((0, 1, 0))).normalized()
            wrist_deg = math.degrees(ya.angle(yb, 0.0))
            print(f"[laser] wrist bend mid-sweep {wrist_deg:.0f} deg")
        if found:
            problems.append(f)
        for pb in rig.pose.bones:
            pb.rotation_mode = "XYZ"
            loc, eul = final.get(pb.name, (Vector(), Euler()))
            pb.location = loc
            pb.rotation_euler = eul
            pb.keyframe_insert("location", frame=f)
            pb.keyframe_insert("rotation_euler", frame=f)
        rig["nexus_limit"] = limit_rest + feed_w
        rig.keyframe_insert('["nexus_limit"]', frame=f)

    # Dense bake: the game draws 60 frames a second and blends each bone on its own between keys. This
    # chain slides along its curve, so a bone can turn a lot between two 24 fps keys and the blended chain
    # leaves the path: the hand lurches between keys. So key the solved pose at every game frame (BAKE_FPS),
    # from the same solve as the 24 fps pass above (the one checked against the body and the other arms).
    if args.bake_fps != 24 and args.phase != "aim":
        bpy.data.actions.remove(action)
        action = bpy.data.actions.new(f"arm{k}_laser_{args.phase}")
        rig.animation_data.action = action

        def at_(lst, x):
            i_ = int(x)
            u_ = x - i_
            a_ = lst[min(i_, len(lst) - 1)]
            b_ = lst[min(i_ + 1, len(lst) - 1)]
            return a_ + (b_ - a_) * u_

        n_dense = int(round((TOTAL - 1) * args.bake_fps / 24.0)) + 1
        prev = {}
        for F in range(1, n_dense + 1):
            f = 1.0 + (F - 1) * 24.0 / args.bake_fps
            local, pose, feed, hb, Jq = solve(f, at_(sm, f), prev, push=at_(PUSH, f))
            prev = {n: v[1] for n, v in local.items()}
            wgt = phase_weight(f)
            for pb in rig.pose.bones:
                rl, re = rest_local.get(pb.name, (Vector(), Euler()))
                sl, se = local.get(pb.name, (Vector(), Euler()))
                qa_, qb_ = re.to_quaternion(), se.to_quaternion()
                if qa_.dot(qb_) < 0:
                    qb_.negate()
                pb.rotation_mode = "XYZ"
                pb.location = rl.lerp(sl, wgt)
                pb.rotation_euler = qa_.slerp(qb_, wgt).to_euler("XYZ", se)
                pb.keyframe_insert("location", frame=F)
                pb.keyframe_insert("rotation_euler", frame=F)
            rig["nexus_limit"] = limit_rest + feed * wgt
            rig.keyframe_insert('["nexus_limit"]', frame=F)
        action["bake_fps"] = args.bake_fps
        print(f"[laser] baked {n_dense} keys at {args.bake_fps} fps")

    add_view_mask(mesh, rig)
    c = rows[min(len(rows), CONTACT) - 1]
    print(f"[laser] arm {k}: target x {tx:+.2f}, {td:.2f} depths in front; feed max {max(feeds):.3f} of {max_feed:.3f} "
          f"available, min {min(feeds):.3f}; at contact {c['feed']:.3f}")
    print(f"[laser] loop raise {min(sm[1:]):.2f}-{max(sm[1:]):.2f} depths; hand above ground at contact {c['hand_above_ground']:.3f}")
    if max(feeds) > max_feed:
        print(f"[laser] WARNING: the arm runs out of hidden length (needs {max(feeds):.3f})")
    if min(r["hand_above_ground"] for r in rows) < -0.01:
        print(f"[laser] warning: hand goes below the ground ({min(r['hand_above_ground'] for r in rows):.3f})")
    if problems:
        runs, s0, p_ = [], problems[0], problems[0]
        for f in problems[1:]:
            if f != p_ + 1:
                runs.append((s0, p_))
                s0 = f
            p_ = f
        runs.append((s0, p_))
        print(f"[laser] frames within {args.margin} of the body or another arm: {runs}")
        first = next(r for r in rows if r["issues"])
        print(f"[laser]   e.g. frame {first['frame']}: {first['issues'][:3]}")
    else:
        print(f"[laser] clear of the body and the other arms on every frame (margin {args.margin})")

    scene.frame_start, scene.frame_end = 1, int(action.frame_range[1])
    scene.frame_set(1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({
        "arm": k, "action": action.name, "phase": args.phase, "frames": TOTAL, "depth": depth, "game_scale": SCALE,
        "fingertip": TIP, "fingertip_length": C.length[TIP], "knuckle": KNUCKLE, "centre_blender": [bcx, bcy], "aim_height": AIM_HEIGHT,
        "aim_yaws": AIM_YAWS, "aim_dists": AIM_DISTS, "centre_aim": list(CENTRE_AIM),
        "aim_poses": [{"frame": i_ + 1, "yaw": a_[0], "dist": a_[1]} for i_, a_ in enumerate(AIMS)] if args.phase == "aim" else [],
        "target_depths": {"x": tx, "dist": td}, "target_world": list(target),
        "visible_length_rest": c_N, "hidden_length": hidden.length, "feed_max": max(feeds), "feed_min": min(feeds),
        "nexus_limit_rest": limit_rest, "problem_frames": problems, "frames_detail": rows,
    }, indent=2), encoding="utf-8")
    print(f"[laser] wrote action {action.name} -> {args.out}")


if __name__ == "__main__":
    main()
