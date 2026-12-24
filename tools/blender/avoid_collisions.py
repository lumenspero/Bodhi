"""Clear hand-to-hand hits in the combined idle loop by easing the responsible arm back (M3.2).

Every capsule hit (red: hand capsules of two arms overlap, or come within --target) is treated as
real. For each frame the solver picks the arm that yields:
  - the arm in the more active clip (dynamic > mid > passive) yields;
  - if both arms are in the same kind of clip, both yield together.
Yielding scales that arm's spine sway toward its rest pose (the spread pose from idle_arm.py) by a
factor s in [0, 1], found by binary search, just far enough to clear. Fingers are not changed.

The per-frame factors are then smoothed with a min filter followed by a box average of the same
width. The result is never above what each frame needed, so smoothing cannot bring a hit back. The
loop wraps, so the start and end of the loop join. Up to --rounds solve passes run until clear.

Poses are computed with forward kinematics from the action curves, checked against Blender at
frame 1, so the solver does not need a depsgraph update per test.

Run from the repo root on the combined file:
    blender -b assets/work/anim/bodhi_loop_combined.blend -P tools/blender/avoid_collisions.py -- \
        --schedule assets/work/anim/idle_schedule.json --loop-reports docs/progress \
        --out assets/work/anim/bodhi_loop_avoid.blend --yield-out assets/work/anim/idle_yield.json \
        --report docs/progress/M3.2_loop_avoid.json
"""

import argparse
import json
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Vector

_here = Path(sys.argv[sys.argv.index("-P") + 1]).resolve().parent if "-P" in sys.argv else Path(__file__).parent
sys.path.insert(0, str(_here))
from combine_idle_check import (ARM_ORDER, add_band_proxies, capsule_radii, hand_tags,  # noqa: E402
                                id_fcurves, runs_of, seg_seg_distance)

RANK = {"passive": 0, "mid": 1, "dynamic": 2}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--schedule", type=Path, required=True)
    p.add_argument("--loop-reports", type=Path, required=True, help="folder with M3.2_loop_k.json (rest spread)")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--yield-out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--target", type=float, default=0.01, help="capsule gap each solved frame must reach")
    p.add_argument("--amber", type=float, default=0.03)
    p.add_argument("--radius-pct", type=float, default=0.75)
    p.add_argument("--window", type=int, default=12, help="half width of the smoothing, in frames")
    p.add_argument("--rounds", type=int, default=3)
    a = p.parse_args(argv)
    for k in ("schedule", "loop_reports", "out", "yield_out", "report"):
        setattr(a, k, getattr(a, k).resolve())
    return a


class Arm:
    def __init__(self, k, rig, mesh, spread, radius_pct, total, start=None):
        self.k, self.rig, self.mesh = k, rig, mesh
        bones = rig.data.bones
        roots = [b for b in bones if b.parent is None]
        if len(roots) != 1:
            raise SystemExit(f"[avoid] {rig.name}: expected one root bone")
        self.root = start or roots[0].name
        spine, b = [], bones[self.root]
        while b.name != "palm":
            spine.append(b.name)
            if len(b.children) != 1:
                break
            b = b.children[0]
        self.spine = set(spine)
        self.order, queue = [], [roots[0]]
        while queue:
            b = queue.pop(0)
            self.order.append(b.name)
            queue.extend(b.children)
        self.parent = {b.name: (b.parent.name if b.parent else None) for b in bones}
        self.rest_rel = {b.name: (b.parent.matrix_local.inverted() @ b.matrix_local if b.parent else b.matrix_local)
                         for b in bones}
        self.length = {b.name: b.length for b in bones}
        self.tags = hand_tags(rig)
        self.radii = capsule_radii(rig, mesh, list(self.tags), radius_pct)
        self.spread = Vector(spread)
        curves = {}
        for fc in id_fcurves(rig):
            if fc.data_path.endswith(".rotation_euler") and fc.data_path.startswith('pose.bones["'):
                curves[(fc.data_path[12:fc.data_path.index('"]')], fc.array_index)] = fc
        self.curves = curves
        names = {n for n, _ in curves}
        self.rot = [None] + [{n: Vector([curves[(n, i)].evaluate(f) if (n, i) in curves else 0.0 for i in range(3)])
                              for n in names} for f in range(1, total + 1)]

    def caps(self, f, s):
        mw = self.rig.matrix_world
        pose, out = {}, {}
        zero = Vector((0.0, 0.0, 0.0))
        for n in self.order:
            r = self.rot[f].get(n, zero)
            if n in self.spine:
                r = (self.spread + (r - self.spread) * s) if n == self.root else r * s
            m = self.rest_rel[n] @ Euler(r, "XYZ").to_matrix().to_4x4()
            par = self.parent[n]
            pose[n] = pose[par] @ m if par else m
            if n in self.tags:
                w = mw @ pose[n]
                out[n] = (w.translation.copy(), w @ Vector((0.0, self.length[n], 0.0)))
        return out


def gap(arm_a, ca, arm_b, cb):
    best = float("inf")
    for na, (ha, ta) in ca.items():
        for nb, (hb, tb) in cb.items():
            best = min(best, seg_seg_distance(ha, ta, hb, tb) - arm_a.radii[na] - arm_b.radii[nb])
    return best


def clip_at(schedule, arm, f):
    for sgm in schedule["segments"]:
        if sgm["arm"] == arm and sgm["start"] <= f - 1 < sgm["start"] + sgm["length"]:
            return sgm["clip"]
    return "passive"


def solve_frame(arms, f, cap_s, schedule, target):
    """Largest s per arm (at most cap_s) that clears all adjacent hits at frame f."""
    s = dict(cap_s)
    caps = {k: arms[k].caps(f, s[k]) for k in arms}
    pairs = list(zip(ARM_ORDER, ARM_ORDER[1:]))
    stuck = []
    for _ in range(8):
        reds = [(a, b) for a, b in pairs if (a, b) not in stuck and gap(arms[a], caps[a], arms[b], caps[b]) < target]
        if not reds:
            break
        a, b = reds[0]
        ra, rb = RANK[clip_at(schedule, a, f)], RANK[clip_at(schedule, b, f)]
        group = [a] if ra > rb else [b] if rb > ra else [a, b]
        group = [x for x in group if s[x] > 0.0] or [x for x in (a, b) if s[x] > 0.0]
        if not group:
            stuck.append((a, b))
            continue

        def clear(t):
            trial = {x: arms[x].caps(f, t) for x in group}
            return gap(arms[a], trial.get(a, caps[a]), arms[b], trial.get(b, caps[b])) >= target

        hi = min(s[x] for x in group)
        if not clear(0.0):
            for x in group:
                s[x] = 0.0
                caps[x] = arms[x].caps(f, 0.0)
            continue
        lo = 0.0
        for _ in range(10):
            mid = 0.5 * (lo + hi)
            if clear(mid):
                lo = mid
            else:
                hi = mid
        for x in group:
            s[x] = lo
            caps[x] = arms[x].caps(f, lo)
    return s, stuck


def smooth(values, w):
    n = len(values)
    eroded = [min(values[(i + d) % n] for d in range(-w, w + 1)) for i in range(n)]
    return [sum(eroded[(i + d) % n] for d in range(-w, w + 1)) / (2 * w + 1) for i in range(n)]


def verify(arms, scale, total, amber):
    pairs = [(a, b) for i, a in enumerate(ARM_ORDER) for b in ARM_ORDER[i + 1:]]
    red = {f"arm{a}-arm{b}": [] for a, b in pairs}
    amb = {f"arm{a}-arm{b}": [] for a, b in pairs}
    history = {(k, n): [] for k in arms for n in arms[k].tags}
    rank = {"green": 0, "amber": 1, "red": 2}
    for f in range(1, total + 1):
        caps = {k: arms[k].caps(f, scale[k][f - 1]) for k in arms}
        band = {key: "green" for key in history}
        for a, b in pairs:
            pmin = float("inf")
            for na, (ha, ta) in caps[a].items():
                for nb, (hb, tb) in caps[b].items():
                    g = seg_seg_distance(ha, ta, hb, tb) - arms[a].radii[na] - arms[b].radii[nb]
                    pmin = min(pmin, g)
                    bb = "red" if g < 0.0 else ("amber" if g < amber else "green")
                    for key in ((a, na), (b, nb)):
                        if rank[bb] > rank[band[key]]:
                            band[key] = bb
            if pmin < 0.0:
                red[f"arm{a}-arm{b}"].append(f)
            elif pmin < amber:
                amb[f"arm{a}-arm{b}"].append(f)
        for key in history:
            history[key].append((f, band[key]))
    return red, amb, history


def bake(arm, scale):
    for (n, i), fc in arm.curves.items():
        if n not in arm.spine:
            continue
        base = arm.spread[i] if n == arm.root else 0.0
        for kp in fc.keyframe_points:
            f = int(round(kp.co[0]))
            if f < 1 or f >= len(arm.rot):
                continue
            new = base + (arm.rot[f][n][i] - base) * scale[f - 1]
            d = new - kp.co[1]
            kp.co[1] = new
            kp.handle_left[1] += d
            kp.handle_right[1] += d
        fc.update()


def main():
    args = parse_args()
    schedule = json.loads(args.schedule.read_text(encoding="utf-8"))
    total = schedule["total_frames"]
    scene = bpy.context.scene
    arms = {}
    for k in ARM_ORDER:
        rig, mesh = bpy.data.objects.get(f"Armature {k}"), bpy.data.objects.get(f"bodhi_arm_{k}")
        if rig is None or mesh is None:
            raise SystemExit(f"[avoid] combined file lacks Armature {k} or bodhi_arm_{k}")
        rep = args.loop_reports / f"M3.2_loop_{k}.json"
        spread = [0.0, 0.0, 0.0]
        start = None
        if rep.exists():
            start = json.loads(rep.read_text(encoding="utf-8")).get("sway_start_bone")
            info = json.loads(rep.read_text(encoding="utf-8")).get("rest_spread") or {}
            if info.get("axis"):
                spread["XYZ".index(info["axis"])] = __import__("math").radians(info["deg"])
        else:
            print(f"[avoid] warning: {rep.name} missing; arm {k} rest spread taken as 0")
        arms[k] = Arm(k, rig, mesh, spread, args.radius_pct, total, start)
        print(f"[avoid] arm {k}: spine {len(arms[k].spine)} bones, rest spread {[round(x, 4) for x in spread]}")

    scene.frame_set(1)
    err = max((arms[k].caps(1, 1.0)["palm"][0] - arms[k].rig.matrix_world @ arms[k].rig.pose.bones["palm"].head).length
              for k in arms)
    print(f"[avoid] forward kinematics vs Blender at frame 1: max palm error {err:.6f}")
    if err > 1e-3:
        raise SystemExit("[avoid] forward kinematics does not match Blender; stopping before any change")

    required = {k: [1.0] * total for k in arms}
    scale = {k: [1.0] * total for k in arms}
    stuck_frames = {}
    for rnd in range(1, args.rounds + 1):
        for f in range(1, total + 1):
            s, stuck = solve_frame(arms, f, {k: scale[k][f - 1] for k in arms}, schedule, args.target)
            for k in arms:
                required[k][f - 1] = min(required[k][f - 1], s[k])
            for pair in stuck:
                stuck_frames.setdefault(f"arm{pair[0]}-arm{pair[1]}", set()).add(f)
        scale = {k: smooth(required[k], args.window) for k in arms}
        red, amb, history = verify(arms, scale, total, args.amber)
        n_red = sum(len(v) for v in red.values())
        print(f"[avoid] round {rnd}: red frames left {n_red}; "
              f"yield frames per arm {{{', '.join(f'{k}: {sum(1 for x in scale[k] if x < 0.999)}' for k in ARM_ORDER)}}}")
        if n_red == 0:
            break

    for key, frames in red.items():
        if frames:
            print(f"[avoid] still red {key}: {runs_of(frames, 1)[:10]}")
    for key, frames in stuck_frames.items():
        print(f"[avoid] rest-pose contact {key} (both arms at rest still touch): {runs_of(sorted(frames), 1)[:10]}")
    for k in ARM_ORDER:
        lo = min(scale[k])
        print(f"[avoid] arm {k}: lowest sway scale {lo:.2f} (1 = untouched)")

    for k in arms:
        bake(arms[k], scale[k])

    old = bpy.data.collections.get("finger_bands")
    if old is not None:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(old)
    for m in list(scene.timeline_markers):
        if m.name.startswith(("RED ", "AMBER ")):
            scene.timeline_markers.remove(m)
    add_band_proxies(scene, {k: (a.rig, a.mesh) for k, a in arms.items()},
                     {k: a.tags for k, a in arms.items()}, {k: a.radii for k, a in arms.items()}, history)
    for key in red:
        for r0, r1 in runs_of(red[key], 1):
            scene.timeline_markers.new(f"RED {key} {r0}-{r1}", frame=r0)
        for r0, r1 in runs_of(amb[key], 1):
            scene.timeline_markers.new(f"AMBER {key} {r0}-{r1}", frame=r0)

    scene.frame_start, scene.frame_end = 1, total
    scene.frame_set(1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.yield_out.parent.mkdir(parents=True, exist_ok=True)
    args.yield_out.write_text(json.dumps({"total_frames": total, "note": "spine sway scale per arm per frame",
                                          "scale": {str(k): [round(x, 4) for x in scale[k]] for k in ARM_ORDER}}),
                              encoding="utf-8")
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({
        "target": args.target, "window": args.window,
        "red_left": {k: runs_of(v, 1) for k, v in red.items()},
        "amber": {k: runs_of(v, 1) for k, v in amb.items()},
        "rest_contact": {k: runs_of(sorted(v), 1) for k, v in stuck_frames.items()},
        "lowest_scale": {str(k): min(scale[k]) for k in ARM_ORDER},
    }, indent=2), encoding="utf-8")
    print(f"[avoid] wrote {args.out}, {args.yield_out} and {args.report}")


if __name__ == "__main__":
    main()
