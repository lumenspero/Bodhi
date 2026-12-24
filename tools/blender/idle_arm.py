"""Master idle loop for one Bodhi arm (M3.2).

The loop runs through the arms in order across the body (default 4,1,2,3,0). Each arm has one
dynamic segment of --seg-frames, during which it does its own dynamic pattern. Outside its segment
it does its minimal idle. Only one arm is dynamic at a time.

Blending: angle = (1 - w) * minimal + w * dynamic, where w = sin(pi * t)^2 across the segment and
w = 0 outside it, so every arm starts and ends its segment on its minimal idle, with no pops.
All dynamic segments use one wave per segment, so no arm is faster than another.

Finger wave: the minimal idle uses a small curl (--min-finger-deg); the dynamic segment uses the
full curl (--finger-deg). The pinky leads, the thumb last. Finger chains are sorted across the palm.

Run from the repo root:
    blender -b <arm.blend> -P tools/blender/idle_arm.py -- --rig "Armature k" --arm k \
        --out <out.blend> --report <report.json>
"""

import argparse
import json
import math
import random
import sys
from pathlib import Path

import bpy
from mathutils import Vector

# Dynamic pattern per arm: side sway and to-and-fro amplitudes (degrees at the tip), phase, wave direction.
PATTERNS = {
    4: dict(sway_deg=18.0, fore_deg=0.0, phase=0.0, wave_dir=1),
    1: dict(sway_deg=14.0, fore_deg=8.0, phase=1.6, wave_dir=1),
    2: dict(sway_deg=8.0, fore_deg=16.0, phase=3.1, wave_dir=-1),
    3: dict(sway_deg=12.0, fore_deg=12.0, phase=4.7, wave_dir=1),
    0: dict(sway_deg=20.0, fore_deg=6.0, phase=2.4, wave_dir=-1),
}

# Active clips. period is the frames for one wave. The dynamic clip is half the speed of the first test
# (period 192, was 96); mid sits between dynamic and passive, with a smaller range and a longer period.
CLIPS = {
    "dynamic": dict(period=192, amp=1.0, finger_deg=22.0, skitter_deg=7.0),
    "mid": dict(period=288, amp=0.55, finger_deg=12.0, skitter_deg=4.5),
}

# Minimal (passive) idle per arm: a livelier sway over the whole loop, with its own phase and cycle
# count, so no two arms drift in step. The fingers tap independently (see minimal_angles).
MINIMAL = {
    4: dict(sway_deg=7.0, fore_deg=1.0, phase=0.0, cycles=2),
    1: dict(sway_deg=6.0, fore_deg=2.0, phase=1.0, cycles=3),
    2: dict(sway_deg=8.0, fore_deg=3.0, phase=2.0, cycles=2),
    3: dict(sway_deg=6.0, fore_deg=2.0, phase=3.0, cycles=4),
    0: dict(sway_deg=7.0, fore_deg=3.0, phase=4.0, cycles=3),
}


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--rig", required=True)
    p.add_argument("--arm", type=int, required=True, choices=sorted(PATTERNS))
    p.add_argument("--schedule", type=Path, required=True, help="idle_schedule.json from idle_schedule.py")
    p.add_argument("--name", default="loop")
    p.add_argument("--sway-axis", default="Z", choices=["X", "Y", "Z"])
    p.add_argument("--fore-axis", default="X", choices=["X", "Y", "Z"])
    p.add_argument("--min-finger-deg", type=float, default=14.0, help="finger tap depth in the minimal idle")
    p.add_argument("--min-skitter-deg", type=float, default=2.5, help="finger skitter in the passive idle")
    p.add_argument("--spread-deg", type=float, default=6.0,
                   help="rest fan spread per position from the centre arm; 0 keeps the modelled pose")
    p.add_argument("--finger-axis", default="X", choices=["X", "Y", "Z"])
    p.add_argument("--finger-delay", type=float, default=0.45)
    p.add_argument("--wave-delay", type=float, default=0.35)
    p.add_argument("--thumb-end", default="first", choices=["first", "last"])
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    args = p.parse_args(argv)
    if args.sway_axis == args.fore_axis:
        p.error("--sway-axis and --fore-axis must differ")
    args.schedule = args.schedule.resolve()
    args.out = args.out.resolve()
    args.report = args.report.resolve()
    return args


def chain_from(bone):
    out = [bone]
    while len(bone.children) == 1:
        bone = bone.children[0]
        out.append(bone)
    return out


def spine_chain(rig):
    """Bones that sway: root to palm, or on a long arm only the bones past the nexus.

    Long arms (built by build_long_arm.py) carry a nexus_limit property on the rig and an arm_s
    attribute on the mesh. An extension bone sways only if its skin sits past the nexus at rest, so
    the hidden length stays still and the arm pivots where it leaves Bodhi's back.
    """
    roots = [b for b in rig.data.bones if b.parent is None]
    if len(roots) != 1:
        raise SystemExit(f"[idle] expected one root bone, found {[b.name for b in roots]}")
    chain = []
    bone = roots[0]
    while True:
        chain.append(bone)
        if bone.name == "palm" or len(bone.children) != 1:
            break
        bone = bone.children[0]
    chain = [b for b in chain if b.name != "palm"]
    if "nexus_limit" not in rig.keys():
        return chain
    mesh = next((o for o in bpy.data.objects if o.type == "MESH"
                 and any(m.type == "ARMATURE" and m.object == rig for m in o.modifiers)), None)
    attr = mesh.data.attributes.get("arm_s") if mesh else None
    if attr is None:
        return chain
    vals = [d.value for d in attr.data]
    gidx = {vg.name: vg.index for vg in mesh.vertex_groups}
    sums = {}
    for v in mesh.data.vertices:
        if v.groups:
            g = max(v.groups, key=lambda x: x.weight).group
            sums.setdefault(g, []).append(vals[v.index])
    limit = rig["nexus_limit"]
    for i, b in enumerate(chain):
        vs = sums.get(gidx.get(b.name, -1))
        if not b.name.startswith("E") or (vs and sum(vs) / len(vs) < limit):
            return chain[i:]
    return chain


def finger_chains(rig, thumb_end):
    palm = rig.data.bones.get("palm")
    if palm is None:
        raise SystemExit("[idle] no 'palm' bone")
    chains = [c for c in (chain_from(b) for b in palm.children) if len(c) >= 2]
    if len(chains) != 5:
        raise SystemExit(f"[idle] expected 5 finger chains under palm, found {len(chains)}")
    head = rig.matrix_world @ palm.head_local
    tail = rig.matrix_world @ palm.tail_local
    axis = (tail - head).normalized()
    perp = []
    for c in chains:
        tip = rig.matrix_world @ c[-1].tail_local - head
        perp.append(tip - axis * tip.dot(axis))
    mean = sum(perp, Vector((0.0, 0.0, 0.0))) / 5.0
    lateral = axis.cross(mean).normalized()
    order = sorted(range(5), key=lambda i: perp[i].dot(lateral))
    ordered = [chains[i] for i in order]
    if thumb_end == "last":
        ordered.reverse()
    return ordered


def angle_vec(axis, value):
    v = [0.0, 0.0, 0.0]
    v["XYZ".index(axis)] = value
    return v


def add_vec(a, b):
    return [x + y for x, y in zip(a, b)]


def scale_vec(a, s):
    return [x * s for x in a]


def action_fcurves(action, rig):
    if hasattr(action, "fcurves"):
        return list(action.fcurves)
    slot = rig.animation_data.action_slot
    curves = []
    for layer in action.layers:
        for strip in layer.strips:
            bag = strip.channelbag(slot)
            if bag is not None:
                curves.extend(bag.fcurves)
    return curves


def skitter_press(arm, order, f, total):
    """Per-finger tap rhythm, 0..1. Same rhythm in every clip; only its depth changes.

    The cycle count is an integer over the loop (one tap every 48 to 96 frames), so the loop stays
    seamless. The shape eases in and out, with no hard edges.
    """
    rng = random.Random(7000 + 1000 * arm + order)
    cycles = rng.randint(max(1, total // 96), max(1, total // 48))
    offset = rng.uniform(0.0, 2.0 * math.pi)
    return (0.5 - 0.5 * math.cos(2.0 * math.pi * cycles * f / total + offset)) ** 2


def minimal_angles(spine, fingers, m, f, total, args, arm):
    """Passive idle at loop frame f (0-based). Periodic over the whole loop.

    Sway: a travelling wave at m['cycles'] per loop. Fingers: each finger taps on its own cycle count
    (2 to 5 per loop) and its own phase, shaped as a short press and release, like typing or piano keys.
    """
    phase = 2.0 * math.pi * f / total * m["cycles"]
    angles = {}
    n_spine = max(1, len(spine) - 1)
    norm = 10.0 / max(1, len(spine))
    sway = math.radians(m["sway_deg"])
    fore = math.radians(m["fore_deg"])
    for i, bone in enumerate(spine):
        reach = (0.3 + 0.7 * (i / n_spine)) * norm
        lag = i * args.wave_delay
        side = sway * reach * math.sin(phase + m["phase"] - lag)
        front = fore * reach * math.cos(phase - lag)
        angles[bone.name] = add_vec(angle_vec(args.sway_axis, side), angle_vec(args.fore_axis, front))
    curl = math.radians(args.min_finger_deg)
    for order, chain in enumerate(fingers):
        rng = random.Random(1000 * arm + order)
        cycles = rng.choice([2, 3, 4, 5])
        offset = rng.uniform(0.0, 2.0 * math.pi)
        press = max(0.0, math.sin(2.0 * math.pi * cycles * f / total + offset)) ** 2
        sk = math.radians(args.min_skitter_deg) * skitter_press(arm, order, f, total)
        for j, bone in enumerate(chain):
            weight = (1.0, 1.0, 0.8)[min(j, 2)]
            angles[bone.name] = angle_vec(args.finger_axis, (curl * press + sk) * weight)
    return angles


def dynamic_angles(spine, fingers, p, finger_lead, local, clip, args, f, total):
    """Active clip at frame `local` inside its window. One wave per clip period."""
    c = CLIPS[clip]
    phase = 2.0 * math.pi * local / c["period"]
    sway = math.radians(p["sway_deg"] * c["amp"])
    fore = math.radians(p["fore_deg"] * c["amp"])
    angles = {}
    n_spine = max(1, len(spine) - 1)
    norm = 10.0 / max(1, len(spine))
    for i, bone in enumerate(spine):
        reach = (0.3 + 0.7 * (i / n_spine)) * norm
        lag = i * args.wave_delay * p["wave_dir"]
        side = sway * reach * math.sin(phase + p["phase"] - lag)
        front = fore * reach * math.cos(phase - lag)
        angles[bone.name] = add_vec(angle_vec(args.sway_axis, side), angle_vec(args.fore_axis, front))
    curl = math.radians(c["finger_deg"])
    skitter = math.radians(c["skitter_deg"])
    for order, chain in enumerate(fingers):
        # Skitter: each finger taps on its own short rhythm (18 to 40 frames) and phase, on top of the wave.
        press = skitter_press(args.arm, order, f, total)
        lead = finger_lead[order]
        closed = 0.5 - 0.5 * math.cos(phase - lead)
        for j, bone in enumerate(chain):
            weight = (1.0, 1.0, 0.8)[min(j, 2)]
            angles[bone.name] = angle_vec(args.finger_axis, (curl * closed + skitter * press) * weight)
    return angles


ORDER = [4, 1, 2, 3, 0]  # left (-x) to right (+x)


def spread_vector(rig, root, deg, arm):
    """Constant root rotation that moves this arm's palm outward, away from the centre arm.

    Each axis is probed with a small test rotation, and the one that moves the palm most along x is
    used. Every neighbour gap grows by the same amount, because the spread grows by `deg` per position.
    """
    pos = ORDER.index(arm) - 2
    if pos == 0 or deg == 0.0:
        return (0.0, 0.0, 0.0), None, 0.0
    pb = rig.pose.bones[root.name]
    palm = rig.pose.bones["palm"]
    pb.rotation_mode = "XYZ"

    def palm_x(euler):
        pb.rotation_euler = euler
        bpy.context.view_layer.update()
        return (rig.matrix_world @ palm.head).x

    x0 = palm_x((0.0, 0.0, 0.0))
    probe = math.radians(5.0)
    best_axis, best_dx = None, 0.0
    for axis in "XYZ":
        dx = palm_x(tuple(angle_vec(axis, probe))) - x0
        if abs(dx) > abs(best_dx):
            best_axis, best_dx = axis, dx
    pb.rotation_euler = (0.0, 0.0, 0.0)
    bpy.context.view_layer.update()
    if abs(best_dx) < 1e-4:
        print(f"[idle] spread skipped: no axis moves the palm sideways")
        return (0.0, 0.0, 0.0), None, 0.0
    want = 1.0 if pos > 0 else -1.0
    angle = math.radians(deg * abs(pos)) * want * (1.0 if best_dx > 0 else -1.0)
    return tuple(angle_vec(best_axis, angle)), best_axis, math.degrees(angle)


def main() -> None:
    args = parse_args()
    schedule = json.loads(args.schedule.read_text(encoding="utf-8"))
    total = schedule["total_frames"]
    segs = [s for s in schedule["segments"] if s["arm"] == args.arm]
    for s in segs:
        if s["clip"] not in CLIPS:
            raise SystemExit(f"[idle] unknown clip {s['clip']!r}; expected one of {sorted(CLIPS)}")

    rig = bpy.data.objects.get(args.rig)
    if rig is None:
        raise SystemExit(f"[idle] no object {args.rig!r}")
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")

    spine = spine_chain(rig)
    fingers = finger_chains(rig, args.thumb_end)
    print(f"[idle] spine bones {[b.name for b in spine]}")
    for k, chain in enumerate(fingers):
        print(f"[idle] finger {k} (0 = thumb end): {[b.name for b in chain]}")
    print(f"[idle] arm {args.arm}: {len(segs)} dynamic segments, total {total} frames")

    spread, spread_axis, spread_angle = spread_vector(rig, spine[0], args.spread_deg, args.arm)
    print(f"[idle] rest spread {spread_angle:.1f} deg on {spread_axis} at {spine[0].name}")
    finger_lead = [(4 - order) * args.finger_delay for order in range(5)]
    dyn = PATTERNS[args.arm]
    mini = MINIMAL[args.arm]

    rig.animation_data_create()
    action = bpy.data.actions.new(f"arm{args.arm}_{args.name}")
    rig.animation_data.action = action

    for f in range(total):
        base = minimal_angles(spine, fingers, mini, f, total, args, args.arm)
        angles = {name: tuple(v) for name, v in base.items()}
        for seg in segs:
            local = f - seg["start"]
            if 0 <= local < seg["length"]:
                t = local / seg["length"]
                w = math.sin(math.pi * t) ** 2
                dy = dynamic_angles(spine, fingers, dyn, finger_lead, local, seg["clip"], args, f, total)
                angles = {name: tuple((1.0 - w) * x + w * y for x, y in zip(base[name], dy[name]))
                          for name in base}
                break
        root = spine[0].name
        angles[root] = tuple(a + b for a, b in zip(angles[root], spread))
        for pb in rig.pose.bones:
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = (0.0, 0.0, 0.0)
        for name, euler in angles.items():
            rig.pose.bones[name].rotation_euler = euler
        for pb in rig.pose.bones:
            pb.keyframe_insert(data_path="rotation_euler", frame=f + 1)

    curves = action_fcurves(action, rig)
    if not curves:
        raise SystemExit("[idle] no fcurves were written; check the Blender version's action API")
    for fc in curves:
        fc.modifiers.new(type="CYCLES")

    rig.animation_data.action = action
    bpy.context.scene.frame_start = 1
    bpy.context.scene.frame_end = total
    bpy.ops.object.mode_set(mode="OBJECT")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))

    report = {
        "arm": args.arm,
        "action": action.name,
        "total_frames": total,
        "dynamic_segments": [[s["start"] + 1, s["start"] + s["length"]] for s in segs],
        "rest_spread": {"axis": spread_axis, "deg": spread_angle},
        "sway_start_bone": spine[0].name,
        "sway_bones": len(spine),
        "dynamic_pattern": dyn,
        "minimal_pattern": mini,
        "spine_bones": [b.name for b in spine],
        "fingers_thumb_to_pinky": [[b.name for b in c] for c in fingers],
        "out": str(args.out),
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"[idle] wrote action {action.name} with {len(segs)} dynamic segments -> {args.out}")


if __name__ == "__main__":
    main()
