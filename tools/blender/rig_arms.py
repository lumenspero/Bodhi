"""Rig the five Bodhi arms (M3.1): a 14-bone spine chain, a palm bone with an eye socket, and five
three-bone fingers per hand, with automatic skin weights. Writes a pose-test render per arm.

Geometry (centreline, finger directions, fallback weights) lives in rig_math.py, which is tested
with pytest outside Blender. This file only drives bpy.

Run from the repo root (one arm at a time, or all five with --arm all):
    blender -b assets/work/body_v3/figure_shoulders.blend -P tools/blender/rig_arms.py -- \
        --arm 0 --out-dir assets/work/rig --render-dir docs/progress

Outputs per arm: <out-dir>/bodhi_arm_<k>_rigged.blend, <render-dir>/M3.1_rig_arm_<k>.json (bone
and weight report), and <render-dir>/M3.1_pose_arm_<k>_{rest,bent,curl}.png (pose test).
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rig_math import (  # noqa: E402
    Segment,
    centreline_joints,
    dijkstra,
    direction_kmeans,
    distance_weights,
    finger_joints,
    path_to,
    polyline_distance,
    principal_axis,
    smooth_joints,
)

BONES = 14
FINGERS = 5
FINGER_BONES = 3
HAND_REACH = 0.6  # hand region: within this fraction of the root-to-palm length of the palm point
KNUCKLES = (0.32, 0.58, 0.80)  # MCP, PIP, DIP as fractions of the surface distance palm -> tip
BONE_MIN = 1e-4


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arm", required=True, help="0..4 or 'all'")
    p.add_argument("--out-dir", type=Path, required=True)
    p.add_argument("--render-dir", type=Path, required=True)
    args = p.parse_args(argv)
    # Blender resolves relative paths against its own folder, not the shell's, so make them absolute here.
    args.out_dir = args.out_dir.resolve()
    args.render_dir = args.render_dir.resolve()
    return args


def world_points(obj: bpy.types.Object) -> list[tuple[float, float, float]]:
    m = obj.matrix_world
    return [tuple(m @ v.co) for v in obj.data.vertices]


def eye_for(arm_index: int) -> bpy.types.Object | None:
    prefix = f"eye_arm_{arm_index}_"
    for obj in bpy.data.objects:
        if obj.name.startswith(prefix):
            return obj
    return None


def eye_facing(eye: bpy.types.Object) -> Vector:
    """The thin axis of a flattened eye disc, in world space (matches eyeFacing in the game)."""
    scale = eye.matrix_world.to_scale()
    axis = min(range(3), key=lambda i: abs(scale[i]))
    basis = Vector((1.0 if axis == 0 else 0.0, 1.0 if axis == 1 else 0.0, 1.0 if axis == 2 else 0.0))
    return (eye.matrix_world.to_3x3() @ basis).normalized()


def add_bone(arm_data, name, head, tail, parent=None, connect=False):
    bone = arm_data.edit_bones.new(name)
    bone.head = Vector(head)
    bone.tail = Vector(tail)
    if (bone.tail - bone.head).length < BONE_MIN:
        bone.tail = bone.head + Vector((0.0, 0.0, BONE_MIN * 10))
    if parent is not None:
        bone.parent = parent
        bone.use_connect = connect
    return bone


def build_armature(name, joints, palm, fingers, eye_pos):
    """Creates the armature. `fingers` is a list of 3-joint chains, one per finger."""
    arm_data = bpy.data.armatures.new(f"{name}_rig")
    arm_obj = bpy.data.objects.new(f"{name}_rig", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    arm_obj.show_in_front = True
    bpy.ops.object.mode_set(mode="EDIT")

    chain = []
    parent = None
    for i in range(BONES):
        bone = add_bone(arm_data, f"spine_{i:02d}", joints[i], joints[i + 1], parent, connect=parent is not None)
        chain.append(bone)
        parent = bone
    wrist = add_bone(arm_data, "palm", joints[BONES], palm, parent, connect=True)
    add_bone(arm_data, "eye_socket", eye_pos, eye_pos + (eye_pos - palm).normalized() * 0.02, wrist, connect=False)
    for f, chain_pts in enumerate(fingers):
        fparent = wrist
        for j in range(FINGER_BONES):
            fparent = add_bone(
                arm_data,
                f"finger_{f}_{j}",
                chain_pts[j],
                chain_pts[j + 1],
                fparent,
                connect=j > 0,
            )

    bpy.ops.object.mode_set(mode="OBJECT")
    return arm_obj


def segments_of(arm_obj) -> list[Segment]:
    segs = []
    for bone in arm_obj.data.bones:
        h = arm_obj.matrix_world @ bone.head_local
        t = arm_obj.matrix_world @ bone.tail_local
        segs.append(Segment(bone.name, tuple(h), tuple(t)))
    return segs


def weight_mesh(mesh, arm_obj) -> dict:
    """Automatic weights first; distance weights per vertex if Blender's automatic step fails."""
    bpy.ops.object.mode_set(mode="OBJECT")
    for obj in bpy.context.selected_objects:
        obj.select_set(False)
    mesh.select_set(True)
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    method = "ARMATURE_AUTO"
    try:
        bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    except RuntimeError:
        method = "distance"
        mesh.parent = arm_obj
        mod = mesh.modifiers.new("Armature", "ARMATURE")
        mod.object = arm_obj
        segs = segments_of(arm_obj)
        for seg in segs:
            mesh.vertex_groups.new(name=seg.name)
        for i, v in enumerate(mesh.data.vertices):
            world = tuple(mesh.matrix_world @ v.co)
            for name, w in distance_weights(world, segs).items():
                mesh.vertex_groups[name].add([i], w, "REPLACE")

    # Normalise: every vertex's weights sum to 1 (Blender's automatic step normally does this).
    unweighted = 0
    worst = 0
    for v in mesh.data.vertices:
        total = sum(g.weight for g in v.groups)
        if total <= 0:
            unweighted += 1
            continue
        worst = max(worst, len(v.groups))
        if abs(total - 1.0) > 1e-4:
            for g in v.groups:
                mesh.vertex_groups[g.group].add([v.index], g.weight / total, "REPLACE")
    return {"method": method, "unweighted_vertices": unweighted, "max_influences": worst}


def pose_test(arm_obj, mesh, render_dir: Path, arm_index: int, centre: Vector, extent: float) -> None:
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = 1000
    scene.render.resolution_y = 800
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "MATERIAL"

    cam_data = bpy.data.cameras.new(f"pose_cam_{arm_index}")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = extent * 1.6
    cam = bpy.data.objects.new(f"pose_cam_{arm_index}", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    def set_pose(name: str, rx: float) -> None:
        pb = arm_obj.pose.bones.get(name)
        if pb is None:
            return
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (rx, 0.0, 0.0)

    views = {
        "front": (Vector((0, -extent * 3, 0)), (math.pi / 2, 0, 0)),
        "side": (Vector((extent * 3, 0, 0)), (math.pi / 2, 0, math.pi / 2)),
    }
    poses = {
        "rest": lambda: None,
        "bent": lambda: [set_pose(f"spine_{i:02d}", 0.28 if 5 <= i <= 9 else 0.0) for i in range(BONES)],
        "curl": lambda: [set_pose(f"finger_{f}_{j}", 0.7) for f in range(FINGERS) for j in range(FINGER_BONES)],
    }
    for pose_name, apply in poses.items():
        for pb in arm_obj.pose.bones:
            pb.rotation_euler = (0.0, 0.0, 0.0)
        apply()
        for view_name, (offset, rot) in views.items():
            cam.location = centre + offset
            cam.rotation_euler = rot
            scene.render.filepath = str(render_dir / f"M3.1_pose_arm_{arm_index}_{pose_name}_{view_name}.png")
            bpy.ops.render.render(write_still=True)


def manual_fingers(arm_index: int):
    """Finger chains from empties placed by hand, or None if they aren't all there.

    For each finger k (0 = thumb, 4 = pinky), add two empties in this arm's blend file:
      arm{i}_f{k}_base  at the knuckle where the finger leaves the palm
      arm{i}_f{k}_tip   at the fingertip
    The two interior joints are placed a third and two-thirds of the way between them.
    """
    chains = []
    for k in range(FINGERS):
        base_obj = bpy.data.objects.get(f"arm{arm_index}_f{k}_base")
        tip_obj = bpy.data.objects.get(f"arm{arm_index}_f{k}_tip")
        if base_obj is None or tip_obj is None:
            return None
        base = Vector(base_obj.matrix_world.translation)
        tip = Vector(tip_obj.matrix_world.translation)
        d = tip - base
        chains.append([base, base + d / 3.0, base + d * (2.0 / 3.0), tip])
    return chains


def rig_one(arm_index: int, out_dir: Path, render_dir: Path) -> dict:
    name = f"bodhi_arm_{arm_index}"
    mesh = bpy.data.objects.get(name)
    if mesh is None:
        raise SystemExit(f"[rig] no object {name!r} in this blend")

    points = [Vector(p) for p in world_points(mesh)]
    centre_t, axis_t = principal_axis([tuple(p) for p in points])
    centre = Vector(centre_t)
    axis = Vector(axis_t)
    eye = eye_for(arm_index)
    if eye is not None:
        palm = eye.matrix_world.translation.copy()
        facing = eye_facing(eye)
    else:
        # No eye to anchor the hand: the hand is the wider end, so take the end with more spread.
        def spread(sign: float) -> float:
            ends = [p for p in points if (p - Vector(centre)).dot(axis) * sign > 0.6 * max(
                abs((q - Vector(centre)).dot(axis)) for q in points)]
            return sum((p - Vector(centre)).length for p in ends) / max(1, len(ends))

        if spread(1.0) < spread(-1.0):
            axis = -axis
        palm = max(points, key=lambda p: (p - Vector(centre)).dot(axis))
        facing = Vector((0.0, 0.0, 1.0))
    root = max(points, key=lambda p: (p - palm).length)

    arm_axis = (palm - root).normalized()
    # The spine covers only the arm behind the palm point; the hand gets its own finger chains.
    spine_pts = [p for p in points if (p - palm).dot(arm_axis) <= 0.0] or points
    joints = [Vector(j) for j in smooth_joints(
        centreline_joints([tuple(p) for p in spine_pts], tuple(root), tuple(arm_axis), BONES), passes=2)]

    reach = (palm - root).length
    tip_ids = []  # only filled by the automatic search
    manual = manual_fingers(arm_index)
    if manual is not None:
        print(f"[rig] arm {arm_index}: using hand-placed finger empties")
        fingers = manual
    else:
        # Fingers: surface-distance maxima from the palm are the fingertips. Each finger's joints are
        # placed at knuckle fractions along its path and pulled to the middle of the finger.
        wrist = joints[BONES]
        reach = (palm - root).length
        region = {
            i for i, p in enumerate(points)
            if (p - palm).length < HAND_REACH * reach and (p - palm).dot(arm_axis) > -0.1 * reach
        }
        adj = [[] for _ in points]
        for e in mesh.data.edges:
            a, b = e.vertices
            if a in region and b in region:
                w = (points[a] - points[b]).length
                adj[a].append((b, w))
                adj[b].append((a, w))
        source = min(region, key=lambda i: (points[i] - palm).length)
        dist, prev = dijkstra(adj, source, region)
        pos = [tuple(p) for p in points]
        ahead = [i for i in region if (points[i] - palm).dot(arm_axis) > -0.02 * reach]
        reachable = [i for i in region if dist[i] < float("inf")]
        print(f"[rig] arm {arm_index}: hand region {len(region)} verts, reachable {len(reachable)}, ahead {len(ahead)}")
        # Split the vertices past the palm into FINGERS direction groups; each group's farthest vertex is a tip.
        # Skip vertices at the palm point itself: their direction from the palm is undefined.
        reachable_ahead = [i for i in ahead if dist[i] < float("inf") and (points[i] - palm).length > 1e-4 * reach]
        tip_ids = []
        if len(reachable_ahead) >= FINGERS:
            dirs = [Vector(points[i] - palm).normalized() for i in reachable_ahead]
            _, groups = direction_kmeans(dirs, FINGERS)
            for g in groups:
                if g:
                    tip_ids.append(max((reachable_ahead[j] for j in g), key=lambda i: dist[i]))
        print(f"[rig] arm {arm_index}: fingertip candidates {len(tip_ids)}: " +
              ", ".join(f"{dist[i]:.3f}" for i in tip_ids))
        if len(tip_ids) != FINGERS:
            raise SystemExit(
                f"[rig] arm {arm_index}: found {len(tip_ids)} fingertips, need {FINGERS}. "
                f"Raise HAND_REACH (now {HAND_REACH}) or lower the separation in find_tips. Nothing was saved."
            )
        paths = [path_to(prev, t) for t in tip_ids]
        fingers = []
        if len(paths) == FINGERS:
            path_pts = [[pos[i] for i in path] for path in paths]
            owner_of = {}
            for i in reachable:
                owner_of[i] = min(range(FINGERS), key=lambda f: polyline_distance(pos[i], path_pts[f]))
            for f, path in enumerate(paths):
                owners = [i for i in reachable if owner_of[i] == f]
                chain = finger_joints(pos, dist, path, owners, KNUCKLES)
                fingers.append([Vector(c) for c in chain])
    centres = fingers
    finger_lengths = [round(sum((c[k + 1] - c[k]).length for k in range(len(c) - 1)), 4) for c in fingers]
    print(f"[rig] arm {arm_index}: arm length {reach:.4f}; finger chain lengths {finger_lengths}")

    arm_obj = build_armature(name, joints, palm, fingers, palm + facing * 0.01)
    arm_obj.location = (0.0, 0.0, 0.0)
    report = weight_mesh(mesh, arm_obj)
    bones = [b.name for b in arm_obj.data.bones]

    extent = max((p - Vector(centre)).length for p in points)
    pose_test(arm_obj, mesh, render_dir, arm_index, Vector(centre), extent)

    out_dir.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str((out_dir / f"{name}_rigged.blend").resolve()))
    result = {
        "arm": arm_index,
        "bones": len(bones),
        "bone_names": bones,
        "fingers_found": len(centres),
        "fingertip_candidates": len(tip_ids),
        "arm_length": round(reach, 4),
        "finger_lengths": finger_lengths,
        "eye_anchored": eye is not None,
        **report,
    }
    (render_dir / f"M3.1_rig_arm_{arm_index}.json").write_text(json.dumps(result, indent=2))
    print(f"[rig] arm {arm_index}: {len(bones)} bones, {len(centres)} fingers, {report}")
    return result


def main() -> None:
    args = parse_args()
    indices = range(5) if args.arm == "all" else [int(args.arm)]
    for i in indices:
        rig_one(i, args.out_dir, args.render_dir)


if __name__ == "__main__":
    main()
