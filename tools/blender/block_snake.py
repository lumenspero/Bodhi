"""Block for Bodhi's arms: the arm loops up and over and holds its hand in front of his face (M7.2).

The arm is the slam's snake (slam_snake.py): joints at fixed distances along one path from the nexus, the
nexus limit keyed so length appears only as it leaves the nexus. The hand hangs between the face and the
player, palm to the face, so the player sees its back. Three phases, one run each:

  rise    rest -> up, over and down in front of the face, ending in the centre pose (CENTRE). Fast: an
          arrow takes half a second from the middle of the arena.
  aim     held poses, one per frame, for each (yaw, distance) in YAWS x DISTS: where the player stands
          (degrees from straight ahead, + = Bodhi's left; game metres from his centre). The hand sits on
          the line from the face to the player. The game blends the four around him (bilinear).
  return  the centre pose -> back over the top -> rest.

Run (Blender or bpy) on the arm's long rig file, once per phase:
    blender -b assets/work/rig/long/bodhi_arm_1_long.blend -P tools/blender/block_snake.py -- --arm 1 --phase aim \
        --others-dir assets/work/anim/long --loop-reports docs/progress --hand-poses assets/work/anim/long/hand_poses.json \
        --out assets/work/anim/long/bodhi_arm_1_block_aim.blend --report docs/progress/M7.2_block_aim_1.json
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

_here = Path(sys.argv[sys.argv.index("-P") + 1]).resolve().parent if "-P" in sys.argv else Path(__file__).resolve().parent
sys.path.insert(0, str(_here))
from combine_idle_check import ARM_ORDER, seg_seg_distance  # noqa: E402
from laser_snake import (  # noqa: E402
    Chain, Poly, add_view_mask, bezier_pts, frame_quat, loop_report, smoothstep, spread_euler)

FACE = Vector((-0.0074, -0.0967, -0.1069))  # the face eye's centre (figure units, Blender axes)
SCALE = 5.53652       # game metres per unit (the laser's game_scale)
CENTRE_XY = (-0.00051, 0.01912)  # Bodhi's centre on the floor (the laser's centre_blender)
PLAYER_HEIGHT = 1.4   # game metres: arrows leave the bow about here
YAWS = [-75, -50, -25, 0, 25, 50, 75]
DISTS = [6.0, 10.0, 18.0, 45.0]
CENTRE = (0.0, 18.0)  # the pose the rise ends in and the return starts from
REACH = 0.24          # face to the middle of the hand, at least; further if the hood is in the way
# How far the hanging hand leans toward its own arm's side, degrees: the outer arms come in from the side.
LEAN = {2: 0.0, 1: 32.0, 3: 32.0, 4: 62.0, 0: 62.0}
RISE, RETURN = 12, 27  # frames at 24 a second
# The hand's roll about the arm is shared by the joints of this much of the arm (figure units), not left to
# the wrist alone: a wrist that takes it all wrings the skin thin.
TWIST_SPAN = 1.1
RAISES = [0.0, 0.1, 0.2, 0.3, 0.45, 0.6, 0.8, 1.0, 1.25]
# What a held pose may change to clear the hood, besides the arch's height: how far out the hand is and
# how much of its lean it keeps.
REACHES = [REACH + 0.03 * n for n in range(5)]
LEANS = [1.0, 0.5, 0.0, -0.5]
OUT_OF_BACK = 0.28    # this much of the arm may still be in his back
SKIN = 0.012          # the skin's clearance from the body


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arm", type=int, required=True)
    p.add_argument("--phase", required=True, choices=["rise", "aim", "return"])
    p.add_argument("--margin", type=float, default=0.02)
    p.add_argument("--others-dir", type=Path, required=True)
    p.add_argument("--loop-reports", type=Path, required=True)
    p.add_argument("--hand-poses", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--bake-fps", type=int, default=120)
    a = p.parse_args(argv)
    for k in ("others_dir", "loop_reports", "hand_poses", "out", "report"):
        setattr(a, k, getattr(a, k).resolve())
    return a


def disconnect(rig):
    """Connected bones ignore pose translation, which the solve needs (see laser_snake.py)."""
    if not any(b.use_connect for b in rig.data.bones):
        return
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    rig.hide_set(False)
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for eb in rig.data.edit_bones:
        eb.use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")


def load_others(k, args, nexus):
    """The other arms at rest, as capsules past the nexus."""
    out = {}
    ctx = bpy.data.collections.new("block_others")
    bpy.context.scene.collection.children.link(ctx)
    for j in ARM_ORDER:
        if j == k:
            continue
        with bpy.data.libraries.load(str(args.others_dir / f"bodhi_arm_{j}_loop.blend"), link=False) as (_, dst):
            dst.objects = [f"Armature {j}", f"bodhi_arm_{j}"]
        orig, omesh = dst.objects
        ctx.objects.link(orig)
        ctx.objects.link(omesh)
        if orig.animation_data:
            orig.animation_data.action = None
        bpy.context.view_layer.update()  # its place in the scene, for the capsules
        info = loop_report(args.loop_reports, j)
        start = info.get("sway_start_bone")
        for pb in orig.pose.bones:
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = (0, 0, 0)
            pb.location = (0, 0, 0)
        if start:
            orig.pose.bones[start].rotation_euler = spread_euler(info)
        chain = Chain(orig, omesh)
        pose = chain.fk({start: (Vector(), spread_euler(info))} if start else {})
        # Not its hidden length, nor the stretch where it leaves the back (all five leave one point).
        limit, attr = orig.get("nexus_limit"), omesh.data.attributes.get("arm_s")
        skip = set()
        if attr is not None and limit is not None:
            names = {vg.index: vg.name for vg in omesh.vertex_groups}
            along = {}
            for v in omesh.data.vertices:
                if v.groups:
                    along.setdefault(names[max(v.groups, key=lambda x: x.weight).group], []).append(attr.data[v.index].value)
            skip = {n for n, vs in along.items() if sum(vs) / len(vs) > limit - 0.25}
        out[j] = [c for c in chain.capsules(pose, skip=skip) if ((c[1] + c[2]) * 0.5 - nexus).length > 0.4]
        if "nexus_limit" in orig.keys():
            add_view_mask(omesh, orig)
    return out


def main():
    args = parse_args()
    k, phase = args.arm, args.phase
    rig, mesh = bpy.data.objects[f"Armature {k}"], bpy.data.objects[f"bodhi_arm_{k}"]
    disconnect(rig)
    body = bpy.data.objects["bodhi_body"]
    mw = rig.matrix_world
    A = mw.inverted()
    A3 = A.to_3x3()
    C = Chain(rig, mesh)
    poses = json.loads(args.hand_poses.read_text())[str(k)]
    OPEN = {n: Euler(v).to_quaternion() for n, v in poses["open"].items()}
    FIST = {n: Euler(v).to_quaternion() for n, v in poses["fist"].items()}

    BV = [body.matrix_world @ v.co for v in body.data.vertices]
    tree = BVHTree.FromPolygons(BV, [tuple(p.vertices) for p in body.data.polygons])
    lo, hi = Vector([min(c) for c in zip(*BV)]), Vector([max(c) for c in zip(*BV)])
    D, ground = hi.y - lo.y, lo.z

    info = loop_report(args.loop_reports, k)
    start, spread = info.get("sway_start_bone"), spread_euler(info)
    rest_local = {start: (Vector(), spread.copy())} if start else {}
    rest_pose = C.fk(rest_local)
    joints = [rest_pose[n].translation.copy() for n in C.chain] + [rest_pose["palm"].translation.copy()]
    seg = [(b - a).length for a, b in zip(joints, joints[1:])]
    from_hand = [sum(seg[i:]) for i in range(len(joints))]

    # The nexus on the rest chain, and the hidden route behind it.
    nexus = Vector(json.loads((args.loop_reports / f"M3.2_long_arm_{k}.json").read_text())["nexus"])
    Na = A @ nexus
    best = (float("inf"), 0, 0.0)
    for i in range(len(joints) - 1):
        a, ab = joints[i], joints[i + 1] - joints[i]
        t = max(0.0, min(1.0, (Na - a).dot(ab) / max(1e-12, ab.length_squared)))
        best = min(best, ((a + ab * t - Na).length, i, t))
    _, ni, nt = best
    Np = joints[ni].lerp(joints[ni + 1], nt)
    visible_rest = from_hand[ni + 1] + (joints[ni + 1] - Np).length
    hidden = Poly([Np] + [joints[i] for i in range(ni, -1, -1)])
    rest_vis = Poly([Np] + joints[ni + 1:])
    limit_rest = rig["nexus_limit"]
    others = load_others(k, args, nexus)

    up, back = (A3 @ Vector((0, 0, 1))).normalized(), (A3 @ Vector((0, 1, 0))).normalized()
    fwd = -back
    R0 = joints[-1].copy()
    rx = (mw @ R0).x
    sx = 0.0 if abs(rx) < 0.05 * D else math.copysign(1.0, rx)
    out = A3 @ Vector((sx, 0, 0))
    palm_len = C.length["palm"]

    # The side the fingers close toward is the palm's face.
    mid0 = next(n for n, t in C.tags.items() if t == "f2_0")
    mid2 = next(n for n, t in C.tags.items() if t == "f2_2")
    tip_at = lambda pose: pose[mid2] @ Vector((0, C.length[mid2], 0))  # noqa: E731
    bent = C.fk({**rest_local, mid0: (Vector(), Euler((math.radians(20), 0, 0)))})
    side = 1.0 if (tip_at(bent) - tip_at(rest_pose)).dot(rest_pose["palm"].to_3x3() @ Vector((0, 0, 1))) >= 0 else -1.0
    q_rest = rest_pose["palm"].to_quaternion()

    def player(yaw, dist):
        a = math.radians(yaw)
        return Vector((CENTRE_XY[0] + math.sin(a) * dist / SCALE, CENTRE_XY[1] - math.cos(a) * dist / SCALE,
                       ground + PLAYER_HEIGHT / SCALE))

    def guard(yaw, dist, reach, leaning=1.0):
        """The hand on the line from the face to the player: palm to the face, fingers hanging down and
        leaning across from the arm's own side; the forearm comes down into it from above."""
        u = (player(yaw, dist) - FACE).normalized()
        down = Vector((0, 0, -1))
        down = (down - u * down.dot(u)).normalized()
        across = Vector((-sx, 0, 0))
        across = (across - u * across.dot(u) - down * across.dot(down))
        lean = math.radians(LEAN[k] * leaning)
        g = (down * math.cos(lean) + (across.normalized() if across.length > 1e-6 else across) * math.sin(lean)).normalized()
        centre = FACE + u * reach
        H = centre - g * palm_len * 0.95
        q = frame_quat(A3 @ g, A3 @ -u, side)
        e = (g * 0.92 - u * 0.12).normalized()
        return A @ H, (A3 @ e).normalized(), q

    TOTAL = {"rise": RISE, "aim": len(YAWS) * len(DISTS), "return": RETURN}[phase]
    grid = [(y, d) for d in DISTS for y in YAWS]
    picks = {}  # per aim pose: reach, share of the lean
    keys, centre_pick = [], (REACH, 1.0)

    def herm(vals, scales, j, u):
        def tan(i):
            if i in (0, len(vals) - 1) or scales[i] == 0.0:
                return vals[i] * 0.0
            return (vals[i + 1] - vals[i - 1]) * (scales[i] / (keys[i + 1][0] - keys[i - 1][0]))
        dt, u2, u3 = keys[j][0] - keys[j - 1][0], u * u, u * u * u
        return (vals[j - 1] * (2 * u3 - 3 * u2 + 1) + tan(j - 1) * (dt * (u3 - 2 * u2 + u)) +
                vals[j] * (3 * u2 - 2 * u3) + tan(j) * (dt * (u3 - u2)))

    def sample(f):
        if isinstance(f, tuple):  # an aim pose: (yaw, distance)
            H, e, q = guard(*f, *picks[f])
            return H, e, q, 1.0
        f = max(keys[0][0], min(keys[-1][0], f))
        j = next(i for i in range(1, len(keys)) if f <= keys[i][0])
        u = (f - keys[j - 1][0]) / (keys[j][0] - keys[j - 1][0])
        sc = [key[4] for key in keys]
        qs = [key[3].copy() for key in keys]
        for i in range(1, len(qs)):
            if qs[i - 1].dot(qs[i]) < 0:
                qs[i].negate()
        shape = herm([Vector((key[5], 0, 0)) for key in keys], sc, j, u).x
        return (herm([key[1] for key in keys], sc, j, u), herm([key[2] for key in keys], sc, j, u).normalized(),
                Quaternion(herm([Vector(q[:]) for q in qs], sc, j, u).normalized()), max(0.0, min(1.0, shape)))

    BASE = min(0.05, rest_vis.length * 0.6)
    base_pts = [rest_vis.at(BASE * i / 20) for i in range(21)]
    P1 = base_pts[-1]
    T1 = (rest_vis.at(BASE + 0.01) - rest_vis.at(BASE - 0.01)).normalized()

    def curve(H, e, raise_, shape):
        """From the nexus up over the shoulder and down into the hand along e."""
        span = (H - P1).length
        lift1 = (up * 0.9 + out * 0.5).normalized() * (raise_ * D)
        lift2 = (up * 0.55 + fwd * 0.75 + out * 0.25).normalized() * (raise_ * D)
        h1 = T1 * (0.45 * span) + up * (0.35 * span) + out * (0.12 * span) + lift1
        h2 = -e * (0.75 * span) + fwd * (0.18 * span) + lift2
        bz = Poly(base_pts + bezier_pts(P1, P1 + h1, H + h2, H)[1:])
        if shape >= 1.0:
            return bz
        # Blend with the arm's own rest shape (its end following the hand), by share of the length.
        pts = []
        for p, s in zip(bz.p, bz.s):
            t = s / bz.length
            pts.append((rest_vis.at(t * rest_vis.length) + (H - R0) * t).lerp(p, shape))
        return Poly(pts)

    def flat_hand(f):
        """How far the fingers are into the guard's flat hand (0 at rest)."""
        if isinstance(f, tuple):
            return 1.0
        return smoothstep((f - 1) / 7.0) if phase == "rise" else 1.0 - smoothstep((f - 4) / 18.0)

    # Each joint's part of the hand's roll: growing smoothly toward the hand, the wrist's own among them.
    parts = [max(0.0, 1.0 - c / TWIST_SPAN) ** 0.5 * (seg[max(0, i - 1)]) for i, c in enumerate(from_hand)]
    parts = [x / sum(parts) for x in parts]

    def wring(J, q, roll):
        """The chain's rotations: each bone turns straight from its parent toward its joint, plus its part of
        `roll`. Finds the roll, near the given one, that leaves the wrist only its own part."""
        for _ in range(12):
            rots, parent = [], C.parent[C.chain[0]]
            q0 = (rest_pose[parent].to_quaternion() if parent else Quaternion())
            for i, n in enumerate(C.chain):
                b = q0 @ C.rest_rel[n].to_quaternion()
                q0 = (b @ Vector((0, 1, 0))).rotation_difference((J[i + 1] - J[i]).normalized()) @ b
                q0 = q0 @ Quaternion((0, 1, 0), roll * parts[i])
                rots.append(q0)
            rel = (q0 @ C.rest_rel["palm"].to_quaternion()).inverted() @ q
            left = 2.0 * math.atan2(rel.y, rel.w) - roll * parts[-1]
            left = (left + math.pi) % (2.0 * math.pi) - math.pi
            if abs(left) < 1e-4:
                break
            roll += left
        return rots, roll

    def solve(f, raise_, prev, roll=0.0):
        H, e, q, shape = sample(f)
        vis = curve(H, e, raise_ * shape, shape)
        at = [vis.length - c for c in from_hand]
        J = [vis.at(s) if s >= 0 else hidden.at(-s) for s in at]
        rots, roll = wring(J, q, roll)
        local, pose = {}, {}
        w = flat_hand(f)
        for n in C.order:
            par = C.parent[n]
            base = pose[par] @ C.rest_rel[n] if par else C.rest_rel[n]
            if n in C.chain or n == "palm":
                if n == "palm":
                    want = Matrix.Translation(J[-1]) @ q.to_matrix().to_4x4()
                else:
                    i = C.chain.index(n)
                    want = Matrix.Translation(J[i]) @ rots[i].to_matrix().to_4x4()
                lm = base.inverted() @ want
                local[n] = (lm.translation.copy(), lm.to_3x3().to_euler("XYZ", prev.get(n, Euler())))
            elif n in C.tags:
                # A flat hand with a little curl, so it cups the face.
                qf = OPEN.get(n, Quaternion()).slerp(FIST.get(n, Quaternion()), 0.14)
                local[n] = (Vector(), Quaternion().slerp(qf, w).to_euler("XYZ", prev.get(n, Euler())))
            m = Matrix.Translation(local[n][0]) @ local[n][1].to_matrix().to_4x4() if n in local else Matrix.Identity(4)
            pose[n] = base @ m
        return local, pose, vis.length - visible_rest, {n for i, n in enumerate(C.chain) if at[i + 1] <= 0.0}, at, roll

    def inside(p):
        votes = 0
        for d in (Vector((0, 0, 1)), Vector((1, 0, 0)), Vector((0, -1, 0))):
            hits, o = 0, p.copy()
            for _ in range(64):
                loc, _, _, _ = tree.ray_cast(o, d)
                if loc is None:
                    break
                hits, o = hits + 1, loc + d * 1e-5
            votes += hits % 2
        return votes >= 2

    def issues(pose, skip, at):
        """What is too close, and by how much: (what, bone, depth)."""
        still_in = {n for i, n in enumerate(C.chain) if at[i + 1] < OUT_OF_BACK}
        found = []
        for n, h, t, r in C.capsules(pose, skip=skip):
            if n in still_in:
                continue
            depth = 0.0
            for i in range(5):
                p = h.lerp(t, i / 4)
                loc, _, _, d = tree.find_nearest(p, 0.4)
                if loc is not None and d < 0.2 and inside(p):
                    depth = max(depth, r + SKIN + d)
                elif loc is not None:
                    depth = max(depth, r + SKIN - d)
            if depth > 0.0:
                found.append(("body", n, depth))
            by_nexus = ((h + t) * 0.5 - nexus).length < 0.6
            for j, caps in others.items():
                gap = min((seg_seg_distance(h, t, oh, ot) - r - orr -
                           (-0.01 if by_nexus and ((oh + ot) * 0.5 - nexus).length < 0.6 else args.margin)
                           for _, oh, ot, orr in caps), default=1.0)
                if gap < 0.0:
                    found.append((f"arm{j}", n, -gap))
        return found

    def cost(f, raise_):
        _, pose, _, skip, at, _ = solve(f, raise_, {})
        return sum(max(0.0, d - 0.002) for _, _, d in issues(pose, skip, at))

    def search(cell, beside):
        """The pose for a (yaw, distance) that clears the body and the other arms, staying near the plain
        guard and near the pose `beside` it (the game blends the two)."""
        best = (float("inf"), None, 0.0)
        for reach in REACHES:
            for leaning in LEANS:
                for raise_ in RAISES[:7]:
                    extra = 0.1 * raise_ + 0.6 * (reach - REACH) + 0.04 * (1.0 - leaning)
                    if beside is not None:
                        (r1, l1), h1 = beside
                        extra += 0.1 * abs(raise_ - h1) + 0.6 * abs(reach - r1) + 0.05 * abs(leaning - l1)
                    if extra >= best[0]:
                        continue
                    picks[cell] = (reach, leaning)
                    total = extra + 8.0 * cost(cell, raise_)
                    if total < best[0]:
                        best = (total, picks[cell], raise_)
        picks[cell] = best[1]
        return best[1], best[2]

    # The held pose straight ahead: where the rise ends and the return starts.
    centre_pick, centre_raise = search(CENTRE, None)
    Hc, ec, qc = guard(*CENTRE, *centre_pick)
    chord = (Hc - R0).length
    # Up and forward over the shoulder, then down the front: an arch, not a straight line across.
    crest = R0.lerp(Hc, 0.55) + up * (0.34 * chord) + fwd * (0.3 * chord) + out * (0.1 * chord)
    e_crest = (fwd * 0.75 + up * 0.15 - out * 0.45).normalized()
    e_rest = (joints[-1] - joints[-2]).normalized()
    if phase == "rise":
        keys = [(1, R0, e_rest, q_rest, 0.0, 0.0), (7, crest, e_crest, q_rest.slerp(qc, 0.55), 1.0, 0.8),
                (12, Hc, ec, qc, 0.0, 1.0)]
    elif phase == "return":
        keys = [(1, Hc, ec, qc, 0.0, 1.0), (12, crest, e_crest, q_rest.slerp(qc, 0.5), 0.9, 0.75),
                (25, R0, e_rest, q_rest, 0.0, 0.0)]
    raises = [0.0] * (TOTAL + 1)
    if phase == "aim":
        done = {CENTRE: (centre_pick, centre_raise)}
        near_centre = sorted(grid, key=lambda c: (abs(c[0]), abs(DISTS.index(c[1]) - DISTS.index(CENTRE[1]))))
        for cell in near_centre:
            if cell not in done:
                yaw, dist = cell
                step = 1 if DISTS.index(dist) < DISTS.index(CENTRE[1]) else -1
                beside = (yaw - math.copysign(25, yaw), dist) if yaw else (yaw, DISTS[DISTS.index(dist) + step])
                done[cell] = search(cell, done[beside])
        raises = [0.0] + [done[c][1] for c in grid]
    else:
        # The lowest arch that clears, frame by frame, then smoothed over time and joined to the held pose.
        need = [0.0] * (TOTAL + 1)
        for f in range(1, TOTAL + 1):
            need[f] = min((8.0 * cost(f, h) + 0.05 * h, h) for h in RAISES)[1]
        held = TOTAL if phase == "rise" else 1
        w = 2
        for f in range(1, TOTAL + 1):
            span = need[max(1, f - w):min(TOTAL, f + w) + 1]
            near_held = smoothstep(1.0 - abs(f - held) / 4.0)
            raises[f] = (sum(span) / len(span) + max(span)) / 2 * (1.0 - near_held) + centre_raise * near_held

    def weight(f):
        """How much of the solved pose, against the rest pose."""
        if phase == "rise":
            return smoothstep((f - 1) / 3.0)
        return smoothstep((TOTAL - f) / 5.0) if phase == "return" else 1.0

    def blend(local, w):
        res = {}
        for n in C.order:
            rl, re = rest_local.get(n, (Vector(), Euler()))
            sl, se = local.get(n, (Vector(), Euler()))
            qa, qb = re.to_quaternion(), se.to_quaternion()
            if qa.dot(qb) < 0:
                qb.negate()
            res[n] = (rl.lerp(sl, w), qa.slerp(qb, w).to_euler("XYZ", se))
        return res

    rig.animation_data_create()
    action = bpy.data.actions.new(f"arm{k}_block_{phase}")
    rig.animation_data.action = action
    dense = phase != "aim"
    keys_n = int(round((TOTAL - 1) * args.bake_fps / 24)) + 1 if dense else TOTAL
    # The roll carries on from frame to frame; an aim pose's from the pose beside it, nearer the middle.
    rolls = {}
    if not dense:
        for i in sorted(range(TOTAL), key=lambda i: abs(grid[i][0])):
            yaw, dist = grid[i]
            inner = (yaw - math.copysign(25, yaw), dist) if yaw else None
            rolls[grid[i]] = solve(grid[i], raises[i + 1], {}, rolls.get(inner, 0.0))[5]
    roll = 0.0
    prev, rows, last, speed = {}, [], None, 0.0
    for F in range(1, keys_n + 1):
        f = 1.0 + (F - 1) * 24.0 / args.bake_fps if dense else F
        i = int(f)
        raise_ = raises[i] + (raises[min(TOTAL, i + 1)] - raises[i]) * (f - i)
        local, _, feed, skip, at, roll = solve(f if dense else grid[F - 1], raise_, prev,
                                                    roll if dense else rolls[grid[F - 1]])
        prev = {n: v[1] for n, v in local.items()}
        final = blend(local, weight(f))
        pose = C.fk(final)
        for pb in rig.pose.bones:
            pb.rotation_mode = "XYZ"
            pb.location, pb.rotation_euler = final.get(pb.name, (Vector(), Euler()))
            pb.keyframe_insert("location", frame=F)
            pb.keyframe_insert("rotation_euler", frame=F)
        rig["nexus_limit"] = limit_rest + feed * weight(f)
        rig.keyframe_insert('["nexus_limit"]', frame=F)
        hand = mw @ pose["palm"].translation
        if last is not None and dense:
            speed = max(speed, (hand - last).length * args.bake_fps * SCALE)
        last = hand
        if not dense or (F - 1) % (args.bake_fps // 24) == 0:
            found = issues(pose, skip, at)
            rows.append({"frame": F, "raise": round(raise_, 3), "pick": picks[grid[F - 1]] if not dense else centre_pick, "feed": round(feed * weight(f), 3),
                         "roll": round(math.degrees(roll)), "issues": [(a, b, round(d, 3)) for a, b, d in found if d > 0.01][:6], **({"yaw": grid[F - 1][0], "dist": grid[F - 1][1]} if not dense else {})})
    if dense:
        action["bake_fps"] = args.bake_fps
    add_view_mask(mesh, rig)

    bad = [r["frame"] for r in rows if r["issues"]]
    feeds = [r["feed"] for r in rows]
    print(f"[block] arm {k} {phase}: {TOTAL} frames, feed {min(feeds):.2f} to {max(feeds):.2f} of {hidden.length - 0.05:.2f}, "
          f"raise up to {max(raises):.2f}, top hand speed {speed:.0f} m/s")
    for r in rows:
        if r["issues"]:
            print(f"[block]   close at {r.get('yaw', r['frame'])} {r.get('dist', '')}: {r['issues'][:4]}")
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, int(action.frame_range[1])
    scene.frame_set(1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({
        "arm": k, "action": action.name, "phase": phase, "frames": TOTAL, "game_scale": SCALE,
        "centre_blender": list(CENTRE_XY), "yaws": YAWS, "dists": DISTS, "centre_aim": list(CENTRE),
        "feed_max": max(feeds), "top_speed": speed, "problem_frames": bad, "frames_detail": rows}, indent=2), encoding="utf-8")
    print(f"[block] wrote {action.name} -> {args.out}")


if __name__ == "__main__":
    main()
