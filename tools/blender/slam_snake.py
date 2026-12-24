"""Ground slam for one long Bodhi arm, fed out of the nexus like a snake (M3.2).

The arm never stretches. Its joints sit at fixed distances along one path:
  - behind the nexus, the arm's own hidden route at rest (inside the body, into the ground);
  - past the nexus, a curve from the nexus to the hand, rebuilt every frame.
The visible length L(t) is chosen per beat; the feed is L(t) minus the rest visible length, and the
rig's nexus_limit property is keyed to rest limit + feed, so length appears only as it leaves the nexus.

Beats (24 fps, 104 frames): 1-10 ease out of the rest pose; 10-34 windup (draw back and up, fist);
34-42 telegraph hold with tremble; 42-58 strike, accelerating up over the top in an exaggerated loop
and down onto the ground; 58 palm flat on the ground, fingers splayed; 58-66 bounce; 66-96 recover over
the top; 96-104 ease back into the rest pose.

Hands (with --hand-poses): the windup fist and the landing open palm come from hand_poses.blend (frames 10
and 20, exported by export_hand_poses.py). At contact the palm is tilted until its skin (palm and finger
bases) is level, then set down so the deformed skin touches the ground, knuckle end included; any posed
finger that would dip below the ground turns up at its knuckle just enough to touch it.

Each frame the loop is raised until the visible arm clears the body and the four other arms (held at
their rest pose) by --margin; the raise is then smoothed so it only grows.

Distances use Bodhi depths (body front-to-back size). Bodhi faces -Y; the ground is the body's lowest
point. The contact point is at most 2 depths in front of the body's front face.

Run (Blender or bpy) on the arm's long rig file (it carries the body in its context collection):
    blender -b assets/work/rig/long/bodhi_arm_K_long.blend -P tools/blender/slam_snake.py -- --arm K \
        --others-dir assets/work/anim/long --loop-reports docs/progress \
        --out assets/work/anim/long/bodhi_arm_K_slam.blend --report docs/progress/M3.2_slam_K.json \
        --hand-poses assets/work/anim/long/hand_poses.json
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
TOTAL = 104
CONTACT = 58
BOUNCE = 0.025     # rebound height after the impact (depths; was 0.1)
DIVE_OUT = float(__import__('os').environ.get('SLAM_DIVE_OUT', 0.15))  # outer arms' dive, out from the line (depths)
APEX_OUT = float(__import__('os').environ.get('SLAM_APEX_OUT', 0.5))  # outward part of the apex heading (outer arms)
APEX_V = 0.1        # speed over the top (metres per frame)
PRE_F = int(__import__('os').environ.get('SLAM_PRE_F', 56))  # outer arms: frame above the target
PRE_UP = float(__import__('os').environ.get('SLAM_PRE_UP', 0.7))  # outer arms: height of the point above the target (depths)
PRE_OUT = float(__import__('os').environ.get('SLAM_PRE_OUT', 0.1))  # outer arms: the point above the target, out (depths)
IMPACT = 0.3       # arrival speed at the impact (metres per frame: 7.2 m/s, still accelerating)
BULGES = [0.0, 0.15, 0.3, 0.45, 0.6, 0.8, 1.0, 1.25, 1.5]


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arm", type=int, required=True, choices=sorted(TARGETS))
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
        raise SystemExit("[slam] the long arm file has no bodhi_body in its context")
    mw = rig.matrix_world
    A = mw.inverted()
    A3 = A.to_3x3()
    C = Chain(rig, mesh)
    # Authored finger poses (fist, open palm), as local rotations from rest.
    HP = None
    if args.hand_poses:
        raw = json.loads(args.hand_poses.read_text())[str(k)]
        HP = {pose: {n: Euler(v).to_quaternion() for n, v in raw[pose].items()} for pose in ("fist", "open")}
        print(f"[slam] hand poses from {args.hand_poses.name}: {len(HP['fist'])} finger bones")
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
        raise SystemExit("[slam] need M3.2_long_arm_K.json (from build_long_arm.py) for the nexus point")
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
    print(f"[slam] arm {k}: visible length at rest {c_N:.3f}; hidden length {hidden.length:.3f}; nexus off chain {best[0]:.3f}")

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
    tx, td = TARGETS[k]
    tx = args.target_x if args.target_x is not None else tx
    td = args.target_dist if args.target_dist is not None else td
    if not 0 < td <= MAX_DIST:
        raise SystemExit(f"[slam] target distance {td} depths outside (0, {MAX_DIST}]")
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
    print(f"[slam] palm laid flat: skin height spread {f0_ * 100:.1f} cm -> {f1_ * 100:.1f} cm")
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
    def make_keys(wrist_contact):
        pre = wrist_contact + up * 0.45 * D + back * 0.12 * D
        rebound = wrist_contact + up * BOUNCE * D
        # Impact: the hand arrives at full speed (a little faster than its last stretch, still accelerating)
        # and stops dead; one small rebound (BOUNCE depths) decelerating to a stop, then it settles.
        # arriving along the slam direction (down and a little forward) at IMPACT metres per frame
        # Outer arms come down from above the target (clear of the neighbour's hand) and drop the last stretch
        # at an even speed into the impact (no stall, no second push).
        pre = pre + out * (PRE_OUT * D) + up * ((PRE_UP - 0.45) * D)
        drop = wrist_contact - pre
        pre_v = drop / (CONTACT - PRE_F)
        v_in = e_slam.normalized() * IMPACT if out.length == 0 else pre_v.copy()
        v_out = up * (2.0 * BOUNCE * D / 3.0)
        lift = wrist_contact + up * 0.12 * D
        # Over the top of the loop: heading forward and starting down, outer arms out at their side (so the
        # dive comes down outside the neighbour's hand, not across it).
        v_apex = (fwd * 0.75 + down * 0.35 + out * APEX_OUT).normalized() * APEX_V
        # The dive: two frames out, on the line into the impact, already at speed (outer arms a little further
        # out, clear of the neighbour's hand).
        dive_v = e_slam.normalized() * (IMPACT * 0.9)
        dive = wrist_contact - e_slam.normalized() * (IMPACT * 1.9) + out * (DIVE_OUT * D)
        # Hermite keys: frame, hand, end tangent, palm rotation, curl, (tangent in, tangent out), shape weight.
        # A tangent is a scale (0 = the hand stops at this key, 1 = it flows through at the speed its
        # neighbours imply) or an explicit velocity (metres per frame).
        keys = [
            (10, R0, e_rest, q_rest, 0.0, (0.0, 0.0), 0.0),
            (34, wind, e_wind, q_wind, 70.0, (0.6, 0.6), 0.6),
            (42, wind + up * 0.03 * D, e_wind, q_wind, 75.0, (0.25, 0.25), 0.6),
            (50, apex, e_apex, q_apex, 15.0, (1.0, 1.0), 1.0),
        ] + ([  # outer arms: come down from above the target (clear of the neighbour's hand), then drop
            (PRE_F, pre, e_slam, q_contact, -5.0, (pre_v, pre_v), 1.0),
        ] if out.length > 0 else []) + [
            (CONTACT, wrist_contact, e_slam, q_contact, -4.0, (v_in, v_out), 1.0),
            (61, rebound, e_slam, q_contact, -4.0, (0.0, 0.0), 1.0),
            (64, wrist_contact, e_slam, q_contact, -4.0, (0.0, 0.0), 1.0),   # settled, fingers flat
            (72, lift, e_slam, q_contact, -3.0, (0.35, 0.35), 1.0),            # lift clear (straight up), then relax
            (82, ret, e_apex, q_ret, 10.0, (1.0, 1.0), 0.8),
        ] + ([  # outer arms come back into rest from the outside, clear of the neighbour's hand
            (90, R0 + ((out + up * 0.5).normalized()) * 0.3, e_rest, q_rest.slerp(q_ret, 0.3), 4.0, (0.6, 0.6), 0.3),
        ] if out.length > 0 else []) + [
            (96, R0, e_rest, q_rest, 0.0, (0.0, 0.0), 0.0),
        ]
        return keys

    keys = make_keys(wrist_contact)

    def _tangent(vals, i_, spec, explicit):
        if isinstance(spec, Vector):
            return spec.copy() if explicit else vals[i_] * 0.0
        if spec == 0.0 or i_ == 0 or i_ == len(keys) - 1:
            return vals[i_] * 0.0
        return (vals[i_ + 1] - vals[i_ - 1]) * (spec / (keys[i_ + 1][0] - keys[i_ - 1][0]))

    def _herm(vals, j_, u, dt, explicit=False):
        m0 = _tangent(vals, j_ - 1, keys[j_ - 1][5][1], explicit)
        m1 = _tangent(vals, j_, keys[j_][5][0], explicit)
        u2, u3 = u * u, u * u * u
        return (vals[j_ - 1] * (2 * u3 - 3 * u2 + 1) + m0 * (dt * (u3 - 2 * u2 + u)) +
                vals[j_] * (-2 * u3 + 3 * u2) + m1 * (dt * (u3 - u2)))

    def sample(f):
        """Hand, forearm direction, palm rotation, finger curl and shape weight at frame f: C1 in time
        (no stop-and-go at keys), with the impact's explicit velocities."""
        if f <= keys[0][0] or f >= keys[-1][0]:
            kk = keys[0] if f <= keys[0][0] else keys[-1]
            return kk[1].copy(), kk[2].copy(), kk[3].copy(), kk[4], kk[6]
        j = next(i for i in range(1, len(keys)) if f <= keys[i][0])
        f0, f1 = keys[j - 1][0], keys[j][0]
        u = (f - f0) / (f1 - f0)
        dt = f1 - f0
        pos = _herm([kk[1] for kk in keys], j, u, dt, explicit=True)
        e = _herm([kk[2] for kk in keys], j, u, dt).normalized()
        qs = [kk[3].copy() for kk in keys]
        for i_ in range(1, len(qs)):
            if qs[i_ - 1].dot(qs[i_]) < 0:
                qs[i_].negate()
        q = Quaternion(_herm([Vector(q_[:]) for q_ in qs], j, u, dt).normalized())
        curl = _herm([Vector((kk[4], 0, 0)) for kk in keys], j, u, dt).x
        wsh = max(0.0, min(1.0, _herm([Vector((kk[6], 0, 0)) for kk in keys], j, u, dt).x))
        if 34 <= f <= 42:  # telegraph: a quick shiver, faded in and out
            env = math.sin(math.pi * (f - 34) / 8.0) ** 2
            pos = pos + (out if out.length > 0 else lat) * (0.01 * D * env * math.sin(2 * math.pi * f / 4.0))
        if CONTACT <= f <= 72:
            floor_h = wrist_contact.dot(up)
            if pos.dot(up) < floor_h:
                pos = pos + up * (floor_h - pos.dot(up))
        return pos, e, q, curl, wsh

    rest_vis = Poly([Np] + joints[ni + 1:])

    BASE = min(0.4, rest_vis.length * 0.6)  # the arm keeps its rest line for this far past the nexus
    base_pts = [rest_vis.at(BASE * i / 20) for i in range(21)]
    P1 = base_pts[-1]
    T1 = (rest_vis.at(BASE + 0.01) - rest_vis.at(BASE - 0.01)).normalized()

    SW = max(0.35, 2.5 * seg[-1])

    CUR_F = [0]

    def straight_weight(f):
        """Only around the contact (55-72); fades in over 51-55 and out over 72-76."""
        if 55 <= f <= 72:
            return 1.0
        if 51 < f < 55:
            return smoothstep((f - 51) / 4.0)
        if 72 < f < 76:
            return smoothstep((76 - f) / 4.0)
        return 0.0

    def straight_end(pts, H, e):
        """Outer arms: ease the last stretch onto a straight line along e, so the forearm lines up with
        the hand's approach and the wrist doesn't bend sideways (their loop swings out to clear the neighbour)."""
        kf = straight_weight(CUR_F[0])
        if out.length == 0 or kf <= 0:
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

    def visible_curve(H, e, bulge, wsh):
        chord = (H - P1).length
        if out.length > 0:  # outer arms swing outward, away from their neighbour
            lift1 = (out * 0.9 + up * 0.4 + back * 0.1).normalized() * bulge * D
            lift2 = (out * 0.7 + fwd * 0.5 + up * 0.3).normalized() * bulge * D
        else:
            lift1 = (up * 0.9 + back * 0.1).normalized() * bulge * D
            lift2 = (up * 0.6 + fwd * 0.6).normalized() * bulge * D
        h1 = T1 * (0.45 * chord) + lift1
        h2 = -e * (0.45 * chord) + lift2
        bz = straight_end(base_pts + bezier_pts(P1, P1 + h1, H + h2, H)[1:], H, e)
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
                # curl > 0 blends rest -> fist (full at 75), curl < 0 blends rest -> open palm (full at -3).
                pose_q = HP["fist"][n] if curl >= 0 else HP["open"][n]
                wq = min(1.0, curl / 75.0) if curl >= 0 else min(1.0, -curl / 3.0)
                local[n] = (Vector(), Quaternion().slerp(pose_q, wq).to_euler("XYZ", prev.get(n, Euler())))
            elif n in C.tags:
                jn = int(C.tags[n].split("_")[1])
                local[n] = (Vector(), Euler((math.radians(curl) * (1.0, 1.0, 0.8)[min(jn, 2)], 0, 0)))
            m = Matrix.Translation(local[n][0]) @ local[n][1].to_matrix().to_4x4() if n in local else Matrix.Identity(4)
            pose[n] = base @ m
        if HP is not None:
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

    PALM_TOUCH = 0.002  # palm skin this far above the ground at contact: touching, no z-fighting
    for _ in range(4):
        local_c, pose_c, _, hb_c, Jq_c = solve(CONTACT, 0.0, {})
        _, low_c = issues(pose_c, hb_c, Jq_c)
        if HP is not None:
            low_c = palm_low(local_c)
            if abs(low_c - PALM_TOUCH) < 0.001:
                break
            wrist_contact = wrist_contact + up * (PALM_TOUCH - low_c)
        else:
            if abs(low_c - 0.005) < 0.002:
                break
            wrist_contact = wrist_contact + up * (0.005 - low_c)
        keys[:] = make_keys(wrist_contact)
    if HP is not None:
        # Refit the tilt on the deformed palm and finger-base skin (as posed at contact), then set it down again.
        for rnd in range(2):
            local_c, pose_c, _, _, _ = solve(CONTACT, 0.0, {})
            palm_low(local_c)
            ev = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
            me = ev.to_mesh()
            to_palm = (mw @ pose_c["palm"]).inverted() @ mesh.matrix_world
            skin = [to_palm @ me.vertices[i].co for i in palm_vi]
            ev.to_mesh_clear()
            # Express the skin in the palm frame, then fit the palm's contact rotation.
            q_contact, f0_, f1_ = fit_flat(skin, q_contact)
            print(f"[slam] palm refit on the deformed skin: spread {f0_ * 100:.1f} cm -> {f1_ * 100:.1f} cm")
            keys[:] = make_keys(wrist_contact)
            for _ in range(4):
                local_c, pose_c, _, _, _ = solve(CONTACT, 0.0, {})
                low_c = palm_low(local_c)
                if abs(low_c - PALM_TOUCH) < 0.001:
                    break
                wrist_contact = wrist_contact + up * (PALM_TOUCH - low_c)
                keys[:] = make_keys(wrist_contact)
    print(f"[slam] hand set on the ground at contact (lowest point {low_c:.3f} above it)")
    if HP is not None:
        # The capsules miss some skin (weight blending at the knuckles). Measure each finger's lowest skin on
        # the deformed mesh at contact and lift that finger by the shortfall; repeat until all clear.
        gname = {vg.index: vg.name for vg in mesh.vertex_groups}
        fing_of = {}
        for fi_, segs in FING.items():
            for n_ in segs.values():
                fing_of[n_] = segs[min(segs)]
        fvi = {}
        for v in mesh.data.vertices:
            if v.groups:
                g = gname.get(max(v.groups, key=lambda x: x.weight).group)
                if g in fing_of and not C.tags[g].endswith("_0"):
                    fvi.setdefault(fing_of[g], []).append(v.index)
        for rnd in range(5):
            local_c, pose_c, _, _, _ = solve(CONTACT, 0.0, {})
            palm_low(local_c)  # poses the rig
            ev = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
            me = ev.to_mesh()
            mwm = mesh.matrix_world
            short = {}
            for kn, idx in fvi.items():
                lowv = min((mwm @ me.vertices[i].co).z for i in idx) - ground
                if lowv < 0.0015:
                    short[kn] = 0.002 - lowv
            ev.to_mesh_clear()
            if not short:
                break
            for kn, sh in short.items():
                EXTRA[kn] = EXTRA.get(kn, 0.0) + sh
        LIFTED.clear()
        solve(CONTACT, 0.0, {})
        print("[slam] fingers turned up at contact to clear the ground: " +
              (", ".join(f"{C.tags[kn][:2]} {a_:.0f} deg" for kn, a_ in sorted(LIFTED.items(), key=lambda x: C.tags[x[0]])) or "none"))
        print(f"[slam] finger skin lift at contact: " +
              (", ".join(f"{C.tags[kn][:2]} {v * 100:.1f} cm" for kn, v in sorted(EXTRA.items(), key=lambda x: C.tags[x[0]])) or "none") +
              (f" (still short: {sorted(C.tags[x][:2] for x in short)})" if short else ""))
    # Pass 1: per frame, the smallest hand push (then the lowest loop raise) that clears. No push while the
    # hand is on the ground (55-72), so it still lands on its target.
    PUSHES = [0.0, 0.03, 0.06, 0.1, 0.15, 0.2, 0.28, 0.36]
    LOCKED = range(55, 73)
    w = 6

    def smooth(vals):
        dil = [max(vals[max(1, i - w):min(TOTAL, i + w) + 1]) for i in range(TOTAL + 1)]
        return [0.0] + [sum(dil[max(1, i - w):min(TOTAL, i + w) + 1]) / len(range(max(1, i - w), min(TOTAL, i + w) + 1))
                        for i in range(1, TOTAL + 1)]

    def lock_fade(f):
        if f in LOCKED or f >= 95:
            return 0.0
        dist = min(abs(f - 55), abs(f - 72), abs(95 - f))
        return smoothstep(min(1.0, dist / 3.0))

    need = [0.0] * (TOTAL + 1)
    need_p = [0.0] * (TOTAL + 1)
    for rnd in range(3):
        prev = {}
        for f in range(1, TOTAL + 1):
            pushes = [PUSH[f]] if (f in LOCKED or f >= 95) else [max(PUSH[f], x) for x in PUSHES]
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
        print(f"[slam] avoidance round {rnd + 1}: hand push up to {max(PUSH):.2f} m; frames still close: {left}")
        if not left:
            break
        for f in left:
            if f not in LOCKED and f < 95:
                need_p[f] = min(PUSHES[-1], need_p[f] + 0.06)

    # Pass 2: final poses, eased in and out of the rest pose, keyed with the nexus limit.
    rig.animation_data_create()
    action = bpy.data.actions.new(f"arm{k}_slam")
    rig.animation_data.action = action
    prev = {}
    rows, problems, feeds = [], [], []
    for f in range(1, TOTAL + 1):
        local, pose, feed, hb, Jq = solve(f, sm[f], prev)
        prev = {n: v[1] for n, v in local.items()}
        wgt = smoothstep((f - 1) / 9.0) if f < 10 else (smoothstep((TOTAL - f) / 8.0) if f > 96 else 1.0)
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
            print(f"[slam] wrist bend at contact {wrist_deg:.0f} deg")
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
    if args.bake_fps != 24:
        bpy.data.actions.remove(action)
        action = bpy.data.actions.new(f"arm{k}_slam")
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
            wgt = smoothstep((f - 1) / 9.0) if f < 10 else (smoothstep((TOTAL - f) / 8.0) if f > 96 else 1.0)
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
        print(f"[slam] baked {n_dense} keys at {args.bake_fps} fps")

    add_view_mask(mesh, rig)
    c = rows[CONTACT - 1]
    print(f"[slam] arm {k}: target x {tx:+.2f}, {td:.2f} depths in front; feed max {max(feeds):.3f} of {max_feed:.3f} "
          f"available, min {min(feeds):.3f}; at contact {c['feed']:.3f}")
    print(f"[slam] loop raise {min(sm[1:]):.2f}-{max(sm[1:]):.2f} depths; hand above ground at contact {c['hand_above_ground']:.3f}")
    if max(feeds) > max_feed:
        print(f"[slam] WARNING: the arm runs out of hidden length (needs {max(feeds):.3f})")
    if min(r["hand_above_ground"] for r in rows) < -0.01:
        print(f"[slam] warning: hand goes below the ground ({min(r['hand_above_ground'] for r in rows):.3f})")
    if problems:
        runs, s0, p_ = [], problems[0], problems[0]
        for f in problems[1:]:
            if f != p_ + 1:
                runs.append((s0, p_))
                s0 = f
            p_ = f
        runs.append((s0, p_))
        print(f"[slam] frames within {args.margin} of the body or another arm: {runs}")
        first = next(r for r in rows if r["issues"])
        print(f"[slam]   e.g. frame {first['frame']}: {first['issues'][:3]}")
    else:
        print(f"[slam] clear of the body and the other arms on every frame (margin {args.margin})")

    scene.frame_start, scene.frame_end = 1, int(action.frame_range[1])
    scene.frame_set(1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({
        "arm": k, "action": action.name, "frames": TOTAL, "contact_frame": CONTACT, "depth": depth,
        "target_depths": {"x": tx, "dist": td}, "target_world": list(target),
        "visible_length_rest": c_N, "hidden_length": hidden.length, "feed_max": max(feeds), "feed_min": min(feeds),
        "nexus_limit_rest": limit_rest, "problem_frames": problems, "frames_detail": rows,
    }, indent=2), encoding="utf-8")
    print(f"[slam] wrote action {action.name} -> {args.out}")


if __name__ == "__main__":
    main()
