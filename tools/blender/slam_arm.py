"""Ground slam for one Bodhi arm (M3.2): pitch-style windup, looping strike, palm flat on the ground.

Beats (frames at 24 fps, 104 in total):
    1-10    blend out of the rest-spread pose (the pose the idle loop rests in)
    10-34   windup: the hand draws back behind Bodhi and up, fingers curl to a fist
    34-42   telegraph hold, with a small fast tremble
    42-58   strike: the hand accelerates up and over in a loop and drives down onto the ground
    58-66   contact: palm flat, fingers splayed, one small bounce
    66-96   recover back over the top to rest
    96-104  blend back into the rest-spread pose

How the arm moves. The wrist follows those waypoints. The arm's centreline is a cubic curve from the
shoulder to the wrist; the spine bones are laid along it. When the curve is longer than the arm, the
spine bones are pulled apart (pose location), so the arm grows; the skin stretches across the gaps.
For that the spine bones and the palm are disconnected in the rig (no visible change at rest).
The loop height ("bulge") is raised per frame until the arm clears the body and the four other arms,
then smoothed so it only ever grows. The other arms are checked in their rest-spread pose.

Units. Distances are in Bodhi depths: depth = the seated body's front-to-back size (body bounding box).
Bodhi faces -Y; the ground is the body's lowest point. Each arm's contact target is a lateral offset
and a distance in front of the body's front face, both in depths. The distance must be at most 2.

Run from the repo root on the arm's rig file:
    blender -b assets/work/rig/arms/bodhi_arm_K_parented.blend -P tools/blender/slam_arm.py -- \
        --rig "Armature K" --arm K --out assets/work/anim/bodhi_arm_K_slam.blend \
        --report docs/progress/M3.2_slam_K.json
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

# Contact target per arm, in Bodhi depths: (lateral x from the body centre, distance in front of the body).
TARGETS = {4: (-0.9, 1.3), 1: (-0.45, 1.75), 2: (0.0, 1.9), 3: (0.45, 1.6), 0: (0.9, 1.2)}
MAX_DIST = 2.0
TOTAL = 104
BULGES = [1.0 + 0.25 * i for i in range(13)]  # 1.0 .. 4.0
ZERO = Vector((0.0, 0.0, 0.0))


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--rig", required=True)
    p.add_argument("--arm", type=int, required=True, choices=sorted(TARGETS))
    p.add_argument("--target-x", type=float, default=None, help="lateral target, depths (default per arm)")
    p.add_argument("--target-dist", type=float, default=None, help="distance in front, depths (default per arm)")
    p.add_argument("--margin", type=float, default=0.03, help="clearance to the body and other arms")
    p.add_argument("--body-blend", type=Path, default=Path("assets/work/bodhi_parts.blend"))
    p.add_argument("--body-object", default="bodhi_body")
    p.add_argument("--anim-dir", type=Path, default=Path("assets/work/anim"), help="other arms' loop files")
    p.add_argument("--loop-reports", type=Path, default=Path("docs/progress"), help="M3.2_loop_k.json (rest spread)")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    a = p.parse_args(argv)
    for k in ("body_blend", "anim_dir", "loop_reports", "out", "report"):
        setattr(a, k, getattr(a, k).resolve())
    return a


# ---------- rig model ----------

class Rig:
    def __init__(self, rig, mesh):
        self.rig, self.mesh = rig, mesh
        bones = rig.data.bones
        roots = [b for b in bones if b.parent is None]
        if len(roots) != 1:
            raise SystemExit(f"[slam] {rig.name}: expected one root bone")
        self.root = roots[0].name
        self.spine, b = [], roots[0]
        while b.name != "palm":
            self.spine.append(b.name)
            if len(b.children) != 1:
                raise SystemExit(f"[slam] {rig.name}: spine branches before the palm at {b.name}")
            b = b.children[0]
        self.order, queue = [], [roots[0]]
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

    def fk(self, local):
        """Armature-space pose matrices from local (location, Euler) per bone."""
        pose = {}
        for n in self.order:
            loc, rot = local.get(n, (ZERO, Euler((0.0, 0.0, 0.0))))
            m = Matrix.Translation(loc) @ rot.to_matrix().to_4x4()
            par = self.parent[n]
            pose[n] = (pose[par] @ self.rest_rel[n] if par else self.rest_rel[n]) @ m
        return pose

    def capsules(self, pose):
        """World capsules (name, head, tail, radius). A spine bone spans from its parent's tail, so the
        stretched gap is covered."""
        mw = self.rig.matrix_world
        out = []
        for n in self.order:
            m = mw @ pose[n]
            head, tail = m.translation.copy(), m @ Vector((0.0, self.length[n], 0.0))
            par = self.parent[n]
            if par is not None and (n in self.spine or n == "palm"):
                head = (mw @ pose[par]) @ Vector((0.0, self.length[par], 0.0))
            out.append((n, head, tail, self.radii[n]))
        return out


# ---------- geometry helpers ----------

def smoothstep(u):
    return u * u * (3.0 - 2.0 * u)


EASE = {"inout": smoothstep, "in": lambda u: u * u, "out": lambda u: 1.0 - (1.0 - u) ** 2, "linear": lambda u: u}


def catmull(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    return 0.5 * ((2.0 * p1) + (-p0 + p2) * t + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                  + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3)


def bezier(p0, p1, p2, p3, t):
    u = 1.0 - t
    return p0 * (u ** 3) + p1 * (3 * u * u * t) + p2 * (3 * u * t * t) + p3 * (t ** 3)


def arc_table(ctrl, n=96):
    pts = [bezier(*ctrl, i / n) for i in range(n + 1)]
    acc = [0.0]
    for a, b in zip(pts, pts[1:]):
        acc.append(acc[-1] + (b - a).length)
    return pts, acc


def point_at(pts, acc, s):
    if s <= 0.0:
        return pts[0].copy()
    if s >= acc[-1]:
        return pts[-1].copy()
    lo, hi = 0, len(acc) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if acc[mid] <= s:
            lo = mid
        else:
            hi = mid
    t = (s - acc[lo]) / max(1e-12, acc[hi] - acc[lo])
    return pts[lo].lerp(pts[hi], t)


def parity_inside(tree, p):
    votes = 0
    for d in (Vector((0.0, 0.0, 1.0)), Vector((1.0, 0.0, 0.0)), Vector((0.0, -1.0, 0.0))):
        hits, o = 0, p.copy()
        for _ in range(64):
            loc, _, _, _ = tree.ray_cast(o, d)
            if loc is None:
                break
            hits += 1
            o = loc + d * 1e-5
        votes += hits % 2
    return votes >= 2


def frame_quat(forward, normal, side):
    y = forward.normalized()
    n = normal - y * normal.dot(y)
    if n.length < 1e-6:
        n = Vector((0.0, 0.0, -1.0)) - y * (-y.z)
    z = n.normalized() * side
    x = y.cross(z)
    return Matrix((x, y, z)).transposed().to_quaternion()


def spread_of(reports: Path, j: int) -> Euler:
    rep = reports / f"M3.2_loop_{j}.json"
    v = [0.0, 0.0, 0.0]
    if rep.exists():
        info = json.loads(rep.read_text(encoding="utf-8")).get("rest_spread") or {}
        if info.get("axis"):
            v["XYZ".index(info["axis"])] = math.radians(info["deg"])
    else:
        print(f"[slam] warning: {rep.name} missing; arm {j} rest spread taken as 0")
    return Euler(v)


def append_objects(path: Path, names, collection):
    if not path.exists():
        raise SystemExit(f"[slam] missing {path}")
    with bpy.data.libraries.load(str(path), link=False) as (src, dst):
        missing = [n for n in names if n not in src.objects]
        if missing:
            raise SystemExit(f"[slam] {path.name} lacks {missing}")
        dst.objects = list(names)
    for o in dst.objects:
        collection.objects.link(o)
    return {o.name: o for o in dst.objects}


# ---------- main ----------

def main():
    args = parse_args()
    k = args.arm
    scene = bpy.context.scene
    rig = bpy.data.objects.get(args.rig)
    mesh = bpy.data.objects.get(f"bodhi_arm_{k}")
    if rig is None or mesh is None:
        raise SystemExit(f"[slam] need {args.rig!r} and bodhi_arm_{k} in this file")

    # Disconnect the spine (below the root) and the palm, so pose location can stretch the arm.
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    spine_names = Rig(rig, mesh).spine
    bpy.ops.object.mode_set(mode="EDIT")
    for n in spine_names[1:] + ["palm"]:
        rig.data.edit_bones[n].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    S = Rig(rig, mesh)

    # Context: armless body and the other four arms in their rest-spread pose.
    ctx = bpy.data.collections.new("slam_context")
    scene.collection.children.link(ctx)
    body = append_objects(args.body_blend, [args.body_object], ctx)[args.body_object]
    bverts = [body.matrix_world @ v.co for v in body.data.vertices]
    tree = BVHTree.FromPolygons(bverts, [tuple(p.vertices) for p in body.data.polygons])
    lo = Vector([min(c) for c in zip(*bverts)])
    hi = Vector([max(c) for c in zip(*bverts)])
    depth = hi.y - lo.y
    front_y, ground, top, cx = lo.y, lo.z, hi.z, 0.5 * (lo.x + hi.x)
    print(f"[slam] body: depth {depth:.3f}, front y {front_y:.3f}, ground z {ground:.3f}, top z {top:.3f}")

    others = {}
    for j in ARM_ORDER:
        if j == k:
            continue
        objs = append_objects(args.anim_dir / f"bodhi_arm_{j}_loop.blend", [f"Armature {j}", f"bodhi_arm_{j}"], ctx)
        orig, omesh = objs[f"Armature {j}"], objs[f"bodhi_arm_{j}"]
        if orig.animation_data:
            orig.animation_data.action = None
        R = Rig(orig, omesh)
        sp = spread_of(args.loop_reports, j)
        for pb in orig.pose.bones:
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = (0.0, 0.0, 0.0)
            pb.location = (0.0, 0.0, 0.0)
        orig.pose.bones[R.root].rotation_euler = sp
        others[j] = R.capsules(R.fk({R.root: (ZERO, sp)}))

    # Directions in armature space.
    mw = rig.matrix_world
    A = mw.inverted()
    A3 = A.to_3x3()
    up = (A3 @ Vector((0.0, 0.0, 1.0))).normalized()
    back = (A3 @ Vector((0.0, 1.0, 0.0))).normalized()
    down = -up

    spread = spread_of(args.loop_reports, k)
    rest_local = {S.root: (ZERO.copy(), spread.copy())}
    rest_pose = S.fk(rest_local)
    p0 = rest_pose[S.root].translation.copy()
    R0 = rest_pose["palm"].translation.copy()
    rw = mw @ R0
    side_x = 0.0 if abs(rw.x - cx) < 0.05 * depth else math.copysign(1.0, rw.x - cx)
    out = (A3 @ Vector((side_x, 0.0, 0.0)))

    tx, td = TARGETS[k]
    tx = args.target_x if args.target_x is not None else tx
    td = args.target_dist if args.target_dist is not None else td
    if not 0.0 < td <= MAX_DIST:
        raise SystemExit(f"[slam] target distance {td} depths is outside (0, {MAX_DIST}]")
    target = Vector((cx + tx * depth, front_y - td * depth, ground))
    fwd_w = Vector((target.x - cx, target.y - 0.5 * (lo.y + hi.y), 0.0)).normalized()
    fwd = (A3 @ fwd_w).normalized()
    palm_len, palm_r = S.length["palm"], S.radii["palm"]
    wrist_contact = A @ (target - fwd_w * palm_len * 0.5 + Vector((0.0, 0.0, palm_r * 0.9)))

    # Which side of the palm the fingers close toward (the palm side), as a sign on the palm's Z axis.
    mid_base = next(n for n, t in S.tags.items() if t == "f2_0")
    mid_tip = next(n for n, t in S.tags.items() if t == "f2_2")
    a = S.fk(rest_local)[mid_tip] @ Vector((0.0, S.length[mid_tip], 0.0))
    bent = dict(rest_local)
    bent[mid_base] = (ZERO.copy(), Euler((math.radians(20.0), 0.0, 0.0)))
    b = S.fk(bent)[mid_tip] @ Vector((0.0, S.length[mid_tip], 0.0))
    zpalm = rest_pose["palm"].to_3x3() @ Vector((0.0, 0.0, 1.0))
    side = 1.0 if (b - a).dot(zpalm) >= 0.0 else -1.0
    print(f"[slam] palm side is {'+' if side > 0 else '-'}Z of the palm bone")

    q_rest = rest_pose["palm"].to_quaternion()
    lat = up.cross(fwd).normalized()
    q_wind = Quaternion(lat, math.radians(-50.0)) @ q_rest
    q_apex = frame_quat(fwd + down * 0.6, fwd + down, side)
    q_contact = frame_quat(fwd, down, side)
    q_ret = q_rest.slerp(q_apex, 0.5)

    D = depth
    wind = R0 + back * 0.55 * D + up * 0.4 * D + out * 0.25 * D
    mid = (R0 + wrist_contact) * 0.5
    top_h = (A @ Vector((cx, front_y, top))).dot(up)
    apex_h = max(R0.dot(up), top_h) + 0.45 * D
    apex = mid + up * (apex_h - mid.dot(up)) + out * 0.3 * D
    pre = wrist_contact + up * 0.5 * D + back * 0.15 * D
    bounce = wrist_contact + up * 0.12 * D
    ret = apex.lerp(R0, 0.35)
    keys = [  # frame, wrist, palm rotation, finger curl (deg, + closes), easing into this key
        (10, R0, q_rest, 0.0, "inout"),
        (34, wind, q_wind, 70.0, "inout"),
        (42, wind + up * 0.03 * D, q_wind, 75.0, "inout"),
        (50, apex, q_apex, 15.0, "in"),
        (55, pre, q_contact, -5.0, "in"),
        (58, wrist_contact, q_contact, -15.0, "linear"),
        (62, bounce, q_contact, 0.0, "out"),
        (66, wrist_contact, q_contact, -10.0, "inout"),
        (82, ret, q_ret, 10.0, "inout"),
        (96, R0, q_rest, 0.0, "inout"),
    ]

    def sample(f):
        if f <= keys[0][0]:
            return keys[0][1].copy(), keys[0][2].copy(), keys[0][3]
        if f >= keys[-1][0]:
            return keys[-1][1].copy(), keys[-1][2].copy(), keys[-1][3]
        j = next(i for i in range(1, len(keys)) if f <= keys[i][0])
        f0, f1 = keys[j - 1][0], keys[j][0]
        u = EASE[keys[j][4]]((f - f0) / (f1 - f0))
        pts = [keys[max(0, min(len(keys) - 1, i))][1] for i in (j - 2, j - 1, j, j + 1)]
        pos = catmull(*pts, u)
        qa, qb = keys[j - 1][2], keys[j][2].copy()
        if qa.dot(qb) < 0.0:
            qb.negate()
        q = qa.slerp(qb, u)
        curl = keys[j - 1][3] + (keys[j][3] - keys[j - 1][3]) * u
        if 34 <= f <= 42:
            pos = pos + (out if out.length > 0 else lat) * (0.01 * D * math.sin(2.0 * math.pi * f / 4.0))
        return pos, q, curl

    rest_len = [S.length[n] for n in S.spine]
    total_len = sum(rest_len)
    u0 = (rest_pose[S.root].to_3x3() @ Vector((0.0, 1.0, 0.0))).normalized()
    d0 = (u0 + up * 0.5 + out * 0.3).normalized()

    def solve(f, bulge, prev):
        wrist, q_palm, curl = sample(f)
        dist = (wrist - p0).length
        hv = p0 - wrist
        hv = hv - up * hv.dot(up)
        e = (up + hv.normalized() * 0.4).normalized() if hv.length > 1e-6 else up
        grow = 1.0
        for _ in range(20):
            h = 0.35 * dist * bulge * grow
            p1 = p0 + d0 * h + out * (bulge - 1.0) * 0.3 * D + up * (bulge - 1.0) * 0.2 * D
            p2 = wrist + e * h
            pts, acc = arc_table((p0, p1, p2, wrist))
            if acc[-1] >= total_len:
                break
            grow *= 1.2
        k_st = acc[-1] / total_len
        joints, s = [], 0.0
        for L in rest_len:
            joints.append(point_at(pts, acc, s))
            s += L * k_st
        joints.append(wrist.copy())
        local, pose = {}, {}
        for n in S.order:
            par = S.parent[n]
            base = pose[par] @ S.rest_rel[n] if par else S.rest_rel[n]
            if n in S.spine or n == "palm":
                if n == "palm":
                    head, rot = wrist, q_palm.to_matrix()
                else:
                    i = S.spine.index(n)
                    head = joints[i]
                    d = joints[i + 1] - joints[i]
                    y_rest = S.local_rest[n].to_3x3() @ Vector((0.0, 1.0, 0.0))
                    rot = y_rest.rotation_difference(d.normalized()).to_matrix() @ S.local_rest[n].to_3x3()
                    if n == S.root:
                        head = p0
                want = Matrix.Translation(head) @ rot.to_4x4()
                lm = base.inverted() @ want
                eul = lm.to_3x3().to_euler("XYZ", prev.get(n, Euler((0.0, 0.0, 0.0))))
                loc = lm.translation.copy() if n != S.root else ZERO.copy()
                local[n] = (loc, eul)
            elif n in S.tags:
                j = int(S.tags[n].split("_")[1])
                local[n] = (ZERO.copy(), Euler((math.radians(curl) * (1.0, 1.0, 0.8)[min(j, 2)], 0.0, 0.0)))
            m = Matrix.Translation(local.get(n, (ZERO, None))[0]) @ \
                (local[n][1].to_matrix().to_4x4() if n in local else Matrix.Identity(4))
            pose[n] = base @ m
        return local, k_st

    def issues(local):
        caps = S.capsules(S.fk(local))
        found, clear = [], float("inf")
        for n, h, t, r in caps:
            if n in S.spine[:2]:
                continue  # the shoulder sits in the body by design
            for i in range(5):
                q = h.lerp(t, i / 4.0)
                if parity_inside(tree, q):
                    found.append(("body", n, "inside"))
                    clear = min(clear, -r)
                    break
                loc, _, _, d = tree.find_nearest(q, r + args.margin)
                if loc is not None:
                    clear = min(clear, d - r)
                    if d < r + args.margin:
                        found.append(("body", n, f"{d - r:.3f}"))
                        break
        for j, ocaps in others.items():
            for n, h, t, r in caps:
                for on, oh, ot, orr in ocaps:
                    g = seg_seg_distance(h, t, oh, ot) - r - orr
                    clear = min(clear, g)
                    if g < args.margin:
                        found.append((f"arm{j}", n, f"{on} {g:.3f}"))
        ground_pen = min(min(h.z, t.z) - r for n, h, t, r in caps if n in S.tags) - ground
        return found, clear, ground_pen

    # Pass 1: lowest loop height per frame that clears.
    need = [1.0] * (TOTAL + 1)
    prev = {S.root: spread.copy()}
    for f in range(1, TOTAL + 1):
        for bulge in BULGES:
            local, _ = solve(f, bulge, prev)
            found, _, _ = issues(local)
            if not found:
                break
        need[f] = bulge
        prev = {n: v[1] for n, v in local.items()}

    # Smooth: max filter then box average of the same width, so the result never drops below the need.
    w = 6
    dil = [max(need[max(1, i - w):min(TOTAL, i + w) + 1]) for i in range(TOTAL + 1)]
    sm = [0.0] + [sum(dil[max(1, i - w):min(TOTAL, i + w) + 1]) / len(range(max(1, i - w), min(TOTAL, i + w) + 1))
                  for i in range(1, TOTAL + 1)]

    # Pass 2: final poses, blended with the rest-spread pose at the start and end, then keyed.
    rig.animation_data_create()
    action = bpy.data.actions.new(f"arm{k}_slam")
    rig.animation_data.action = action
    prev = {S.root: spread.copy()}
    rows, problems = [], []
    stretch = []
    for f in range(1, TOTAL + 1):
        local, k_st = solve(f, max(1.0, sm[f]), prev)
        prev = {n: v[1] for n, v in local.items()}
        wgt = smoothstep(min(1.0, (f - 1) / 9.0)) if f < 10 else (smoothstep(min(1.0, (TOTAL - f) / 8.0)) if f > 96 else 1.0)
        final = {}
        for n in S.order:
            rl, re = rest_local.get(n, (ZERO, Euler((0.0, 0.0, 0.0))))
            sl, se = local.get(n, (ZERO, Euler((0.0, 0.0, 0.0))))
            final[n] = (rl.lerp(sl, wgt), Euler([x + (y - x) * wgt for x, y in zip(re, se)]))
        found, clear, gpen = issues(final)
        stretch.append(k_st)
        rows.append({"frame": f, "bulge": round(sm[f], 3), "stretch": round(k_st, 3),
                     "clearance": round(clear, 4), "hand_above_ground": round(gpen, 4), "issues": found[:6]})
        if found:
            problems.append(f)
        for pb in rig.pose.bones:
            pb.rotation_mode = "XYZ"
            loc, eul = final.get(pb.name, (ZERO, Euler((0.0, 0.0, 0.0))))
            pb.location = loc
            pb.rotation_euler = eul
            pb.keyframe_insert(data_path="location", frame=f)
            pb.keyframe_insert(data_path="rotation_euler", frame=f)

    contact = rows[58 - 1]
    print(f"[slam] arm {k}: target x {tx:+.2f}, {td:.2f} depths in front; "
          f"max stretch {max(stretch):.2f}x, at contact {contact['stretch']:.2f}x")
    print(f"[slam] loop height (bulge) {min(sm[1:]):.2f}-{max(sm[1:]):.2f}; "
          f"hand height above ground at contact {contact['hand_above_ground']:.3f}")
    low = min(r["hand_above_ground"] for r in rows)
    if low < -0.01:
        print(f"[slam] warning: hand goes {-low:.3f} below the ground at its lowest")
    if problems:
        runs, s0, p_ = [], problems[0], problems[0]
        for f in problems[1:]:
            if f != p_ + 1:
                runs.append((s0, p_))
                s0 = f
            p_ = f
        runs.append((s0, p_))
        print(f"[slam] frames still within {args.margin} of the body or another arm: {runs}")
        for r in rows:
            if r["issues"]:
                print(f"[slam]   frame {r['frame']}: {r['issues'][:3]}")
                break
    else:
        print(f"[slam] clear of the body and the other arms on every frame (margin {args.margin})")

    scene.frame_start, scene.frame_end = 1, TOTAL
    scene.frame_set(1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({
        "arm": k, "action": action.name, "frames": TOTAL, "contact_frame": 58,
        "depth": depth, "front_y": front_y, "ground_z": ground,
        "target_depths": {"x": tx, "dist": td}, "target_world": list(target),
        "palm_side": "+Z" if side > 0 else "-Z",
        "max_stretch": max(stretch), "problem_frames": problems, "frames_detail": rows,
    }, indent=2), encoding="utf-8")
    print(f"[slam] wrote action {action.name} -> {args.out}")


if __name__ == "__main__":
    main()
