"""Export one long Bodhi arm, rigged and animated, for the game (M3.2 export, M3.3 runtime).

Input: the arm's slam blend (long rig, skinned mesh with the arm_s attribute, slam action, nexus_limit
keyed per frame). Output: one GLB with the skinned arm and these clips, plus a JSON manifest:

    idle_passive, idle_mid, idle_dynamic   pure clips of one activity level each (rules doc, section 2),
                                           all LOOP frames long so they loop seamlessly and stay in phase:
                                           the runtime crossfades them by weight, as the Blender schedule did
    idle_hold                              the rest-spread pose, which the runtime yield scales the sway toward
    slam                                   the ground slam (slam_snake.py)
    swipe (arms 0, 4; --extra-action)      the swiping slap (swipe_snake.py)

The idle motion comes from idle_arm.py's own functions, so it matches the Blender loops. The loop is
2304 frames (96 s at 24 fps): the dynamic wave (192) and the mid wave (288) divide it, and the passive
sway and finger taps are periodic over it by construction.

The manifest carries what the runtime needs and glTF cannot: the nexus limit and its per-frame curve in
the slam, the sway bones, the hand bones with their tags (palm, f{finger}_{joint}), lengths and capsule
radii (farthest weighted vertex, so a capsule encloses its skin).

Each arm's hurt reaction (hurt_arm.py) is an extra action: add
    --extra-action assets/work/anim/long/bodhi_arm_k_hurt.blend:hurt
(or merge it into an existing rig with tools/merge_arm_clip.mjs <rig.glb> <hurt.glb> hurt 0.2).

The palm eye is not in the slam blend: after exporting (and retiming and compressing), add it with
    node tools/attach_palm_eyes.mjs k
which adds it from assets/work/palm_eyes/palm_eyes.json onto the rig's palm bone.

Run:
    blender -b <bodhi_arm_k_slam.blend> -P tools/blender/export_arm_clips.py -- --arm k \
        --atlas-dir assets/work/textures --ext-dir assets/work/textures/ext \
        --out assets/work/export_raw/bodhi_arm_k_rig.glb --manifest public/models/bodhi_arm_k_rig.json
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import sys
from pathlib import Path
from types import SimpleNamespace

import bpy

HERE = Path(__file__).resolve().parent
LOOP = 2304
FPS = 24


def load_module(name: str):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    saved = sys.argv
    sys.argv = [saved[0]]  # the module parses nothing at import, but keep argv clean
    try:
        spec.loader.exec_module(mod)
    finally:
        sys.argv = saved
    return mod


idle = load_module("idle_arm")
check = load_module("combine_idle_check")


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arm", type=int, required=True)
    p.add_argument("--laser-report", type=Path, default=None,
                   help="M3.2_laser_aim_K.json (laser_snake.py --phase aim): the laser's aim grid and fingertip")
    p.add_argument("--throw-report", type=Path, default=None,
                   help="a M3.2_throw_K_y0.json (throw_snake.py): the throw's yaws, grab and release, and the ball")
    p.add_argument("--extra-action", action="append", default=[], metavar="BLEND:NAME",
                   help="another one-shot clip: action armK_NAME from BLEND (e.g. the swipe), with its nexus limit")
    p.add_argument("--atlas-dir", type=Path, required=True)
    p.add_argument("--ext-dir", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--manifest", type=Path, required=True)
    p.add_argument("--frame-step", type=int, default=2, help="export sampling step (2 = 12 samples/s)")
    p.add_argument("--radius-pct", type=float, default=1.0,
                   help="capsule radius as a percentile of vertex distance; 1.0 = farthest vertex, so capsules enclose the skin")
    p.add_argument("--spread-deg", type=float, default=6.0,
                   help="rest fan spread per position from the centre arm (rules doc section 2)")
    return p.parse_args(argv)


def image_material(name, colour, normal, roughness=0.85):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = roughness
    col = nodes.new("ShaderNodeTexImage")
    col.image = bpy.data.images.load(str(colour.resolve()), check_existing=True)
    col.image.colorspace_settings.name = "sRGB"
    links.new(col.outputs["Color"], bsdf.inputs["Base Color"])
    ntex = nodes.new("ShaderNodeTexImage")
    ntex.image = bpy.data.images.load(str(normal.resolve()), check_existing=True)
    ntex.image.colorspace_settings.name = "Non-Color"
    nmap = nodes.new("ShaderNodeNormalMap")
    links.new(ntex.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def three_name(name: str) -> str:
    """three.js PropertyBinding.sanitizeNodeName: spaces to underscores, drops []{}.:/ characters."""
    out = name.replace(" ", "_")
    for ch in "[]{}.:/":
        out = out.replace(ch, "")
    return out


def bake_action(rig, name, frames, pose_fn, bones):
    """Keys rotation_euler on `bones` for frames 1..frames from pose_fn(f0) -> {bone: euler}."""
    act = bpy.data.actions.new(name)
    rig.animation_data.action = act
    for f in range(frames):
        angles = pose_fn(f)
        for n in bones:
            pb = rig.pose.bones[n]
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = angles.get(n, (0.0, 0.0, 0.0))
            pb.keyframe_insert(data_path="rotation_euler", frame=f + 1)
    act.use_frame_range = True
    act.frame_start, act.frame_end = 1, frames
    act.use_fake_user = True
    return act


def main():
    args = parse_args()
    k = args.arm
    rig = bpy.data.objects[f"Armature {k}"]
    mesh = bpy.data.objects[f"bodhi_arm_{k}"]

    # Only this arm goes in the file.
    for o in list(bpy.data.objects):
        if o not in (rig, mesh):
            bpy.data.objects.remove(o, do_unlink=True)
    for m in list(mesh.modifiers):
        if m.type != "ARMATURE":
            mesh.modifiers.remove(m)

    # Materials: the original arm on the M0.2 atlas, the extension on its baked tile.
    mesh.data.materials[0] = image_material(
        f"bodhi_arm_{k}_surface", args.atlas_dir / "bodhi_body_color.png", args.atlas_dir / "bodhi_body_normal.png")
    mesh.data.materials[1] = image_material(
        f"bodhi_arm_{k}_ext", args.ext_dir / f"bodhi_arm_{k}_ext_color.png", args.ext_dir / f"bodhi_arm_{k}_ext_normal.png")

    # arm_s as a glTF custom attribute (the exporter writes attributes whose names start with "_").
    src = mesh.data.attributes["arm_s"]
    vals = [d.value for d in src.data]
    dst = mesh.data.attributes.new("_arm_s", "FLOAT", "POINT")
    for d, v in zip(dst.data, vals):
        d.value = v

    # Slam: its action and the nexus limit it keys per frame.
    slam = rig.animation_data.action
    slam_fps = int(slam.get("bake_fps", FPS))
    slam.name = "slam"
    slam_frames = (int(slam.frame_range[0]), int(slam.frame_range[1]))
    nexus_curve = []
    sc = bpy.context.scene
    for f in range(slam_frames[0], slam_frames[1] + 1):
        sc.frame_set(f)
        nexus_curve.append(round(float(rig["nexus_limit"]), 5))
    # Other one-shot clips (attacks) from their own blends, each with its nexus limit curve.
    extras = {}
    for spec in args.extra_action:
        path, name = spec.rsplit(":", 1)
        with bpy.data.libraries.load(path, link=False) as (src_, dst_):
            dst_.actions = [f"arm{k}_{name}"]
        act = dst_.actions[0]
        if act is None:
            raise SystemExit(f"[export] {path} has no action arm{k}_{name}")
        act.name = name
        rig.animation_data.action = act
        fr = (int(act.frame_range[0]), int(act.frame_range[1]))
        curve = []
        for f in range(fr[0], fr[1] + 1):
            sc.frame_set(f)
            curve.append(round(float(rig["nexus_limit"]), 5))
        act.use_frame_range = True
        act.frame_start, act.frame_end = fr
        act.use_fake_user = True
        extras[name] = (act, fr, curve, int(act.get("bake_fps", FPS)))
        print(f"[export] arm {k}: extra clip {name} ({fr[1] - fr[0] + 1} frames) from {path}")
    # The nexus_limit curve stays in the action; the exporter skips custom properties.
    rig.animation_data.action = None
    nexus_rest = float(rig.get("nexus_limit"))
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
    bpy.context.view_layer.update()

    # Idle clips, from idle_arm.py's functions with its defaults.
    opts = SimpleNamespace(arm=k, sway_axis="Z", fore_axis="X", finger_axis="X", min_finger_deg=14.0,
                           min_skitter_deg=2.5, spread_deg=args.spread_deg, finger_delay=0.45, wave_delay=0.35,
                           thumb_end="first")
    bpy.context.view_layer.objects.active = rig
    spine = idle.spine_chain(rig)
    fingers = idle.finger_chains(rig, opts.thumb_end)
    spread, spread_axis, spread_deg = idle.spread_vector(rig, spine[0], opts.spread_deg, k)
    finger_lead = [(4 - o) * opts.finger_delay for o in range(5)]
    dyn = idle.PATTERNS[k]
    mini = idle.MINIMAL[k]
    root = spine[0].name
    animated = [b.name for b in spine] + [b.name for c in fingers for b in c]
    for c, period in (("dynamic", 192), ("mid", 288)):
        assert LOOP % period == 0, (c, period)

    def with_spread(angles):
        angles = {n: tuple(v) for n, v in angles.items()}
        angles[root] = tuple(a + b for a, b in zip(angles.get(root, (0.0, 0.0, 0.0)), spread))
        return angles

    rig.animation_data_create()
    acts = {}
    acts["idle_passive"] = bake_action(
        rig, "idle_passive", LOOP, lambda f: with_spread(idle.minimal_angles(spine, fingers, mini, f, LOOP, opts, k)), animated)
    for level in ("mid", "dynamic"):
        acts[f"idle_{level}"] = bake_action(
            rig, f"idle_{level}", LOOP,
            lambda f, level=level: with_spread(idle.dynamic_angles(spine, fingers, dyn, finger_lead, f, level, opts, f, LOOP)),
            animated)
    acts["idle_hold"] = bake_action(rig, "idle_hold", 2, lambda f: with_spread({}), animated)
    slam.use_frame_range = True
    slam.frame_start, slam.frame_end = slam_frames
    slam.use_fake_user = True

    # Every action needs a slot on this rig for the exporter to pick it up.
    for act in list(acts.values()) + [slam] + [e[0] for e in extras.values()]:
        rig.animation_data.action = act
    rig.animation_data.action = acts["idle_passive"]

    # Hand capsules (bind pose), from combine_idle_check.py.
    tags = check.hand_tags(rig)
    names = list(tags)
    radii = check.capsule_radii(rig, mesh, names, args.radius_pct)
    hand = [{"bone": n, "node": three_name(n), "tag": tags[n], "length": round(rig.data.bones[n].length, 5),
             "radius": round(radii[n], 5)} for n in names]

    # Arm capsules: every bone of the chain from the root to the palm, with its radius and where its skin
    # sits along the arm (arm_s, distance from the cut). The runtime checks a bone only while its skin is
    # visible and clear of the nexus, where all five arms meet.
    roots = [b for b in rig.data.bones if b.parent is None]
    chain, b = [], roots[0]
    while b is not None and b.name != "palm":
        chain.append(b.name)
        kids = [c for c in b.children]
        b = kids[0] if len(kids) == 1 else next((c for c in kids if c.name == "palm"), None)
    chain_radii = check.capsule_radii(rig, mesh, chain, args.radius_pct)
    gname = {vg.index: vg.name for vg in mesh.vertex_groups}
    s_by_bone = {}
    for v in mesh.data.vertices:
        if v.groups:
            n = gname.get(max(v.groups, key=lambda g: g.weight).group)
            if n in chain_radii:
                s_by_bone.setdefault(n, []).append(vals[v.index])
    # Distance along the arm (arm_s) at each bone's head. arm_s is only measured on the extension (the
    # original arm's skin reads -0.01), so fit s = s0 - (chain length from the root to the head) on the
    # extension bones and use it for the whole chain.
    along, total = {}, 0.0
    for n in chain:
        along[n] = total
        total += rig.data.bones[n].length
    fit = [max(s_by_bone[n]) + along[n] for n in chain if n in s_by_bone and max(s_by_bone[n]) > 0.1]
    s0 = sum(fit) / len(fit)
    body = [{"bone": n, "node": three_name(n), "length": round(rig.data.bones[n].length, 5),
             "radius": round(chain_radii[n], 5), "s_head": round(s0 - along[n], 5)}
            for n in chain if n in chain_radii]

    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.export_scene.gltf(
        filepath=str(args.out.resolve()), export_format="GLB", use_selection=True,
        export_animations=True, export_animation_mode="ACTIONS", export_force_sampling=True,
        export_frame_step=args.frame_step, export_optimize_animation_size=True,
        export_skins=True, export_def_bones=False, export_attributes=True, export_yup=True,
        export_apply=False, export_extras=False)

    manifest = {
        "arm": k,
        "fps": FPS,
        "frame_step": args.frame_step,
        "loop_frames": LOOP,
        "clips": {
            **{n: {"frames": LOOP, "loop": True} for n in ("idle_passive", "idle_mid", "idle_dynamic")},
            "idle_hold": {"frames": 2, "loop": True},
            "slam": {"frames": slam_frames[1] - slam_frames[0] + 1, "fps": slam_fps, "loop": False,
                     "contact_frame": round(1 + (58 - 1) * slam_fps / FPS)},
            **{n: {"frames": fr[1] - fr[0] + 1, "fps": fps_, "loop": False, **({"part": n.split("_")[0]} if n.startswith(("laser_", "throw_")) else {})}
               for n, (_, fr, _, fps_) in extras.items()},
        },
        "nexus_limit": round(nexus_rest, 5),
        "slam_nexus_limit": nexus_curve,
        **{f"{n}_nexus_limit": c for n, (_, _, c, _) in extras.items()},
        "sway_bones": [three_name(b.name) for b in spine],
        "spread": {"bone": three_name(root), "axis": spread_axis, "deg": round(spread_deg, 3)},
        "hand": hand,
        "body": body,
        "mesh": three_name(mesh.name),
    }
    if args.throw_report:
        # The grab and throw (arms 1 and 3): one clip per yaw, blended toward the player; the ball forms in
        # the hand at the grab and leaves it at the release (times in seconds into the clips).
        tr = json.loads(args.throw_report.read_text(encoding="utf-8"))
        fps_t = extras[f"throw_y{int(tr['yaws'][0])}"][3] if extras else FPS
        at = lambda f24: round((1 + (f24 - 1) * fps_t / FPS) / fps_t, 5)  # Blender frame F at F / fps
        b = tr["ball"]
        manifest["throw"] = {
            "yaws": tr["yaws"],
            "clips": {str(int(y)): f"throw_y{int(y)}" for y in tr["yaws"]},
            "grab_time": at(tr["grab_frame"]), "release_time": at(tr["release_frame"]),
            "ball": {"node": three_name("palm"), "radius": b["radius"],
                     "offset": [0.0, round(b["along"] * b["palm_length"], 5), b["out"]]},
        }
    if args.laser_report:
        # The laser (arm 2): rise, held aim poses and return; the game blends the aim poses around the player.
        lr = json.loads(args.laser_report.read_text(encoding="utf-8"))
        cb = lr["centre_blender"]
        manifest["laser"] = {
            "tip_node": three_name(lr["fingertip"]), "tip_length": round(lr["fingertip_length"], 5),
            "knuckle_node": three_name(lr.get("knuckle", lr["fingertip"])),
            "game_scale": round(lr["game_scale"], 5),
            "centre": [round(cb[0], 5), round(-cb[1], 5)],  # figure space x, z (three: z = -Blender y)
            "aim_height": lr["aim_height"], "yaws": lr["aim_yaws"], "dists": lr["aim_dists"],
            "centre_aim": lr["centre_aim"],
            "clips": {"rise": "laser_rise", "aim": "laser_aim", "return": "laser_return"},
        }
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    args.manifest.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    print(f"[export] arm {k}: {len(animated)} animated bones, sway from {root}, spread {spread_deg:.1f} deg; "
          f"clips {list(acts) + ['slam'] + list(extras)}; -> {args.out}")
    # The exporter times every action at the scene rate (24 fps). Clips baked denser are retimed after
    # export (retime_gltf_clips.mjs): their times scale by 24 / bake_fps.
    dense = {"slam": slam_fps, **{n: e[3] for n, e in extras.items()}}
    dense = {n: f for n, f in dense.items() if f != FPS}
    retime = args.out.parent / (args.out.stem + ".retime.json")
    if dense:
        retime.write_text(json.dumps({n: FPS / f for n, f in dense.items()}))
        print(f"[export] arm {k}: retime after export: {dense}")
    elif retime.exists():
        retime.unlink()


if __name__ == "__main__":
    main()
