"""M0.6 asset cleanup: arms back to rest pose, shoe soles. (Back patch tried and rejected: it flattened the hoodie.)

Run in Blender (from the repo root). Input must be the M0.3 parts file, NOT the eyes file:
    blender -b -P tools/blender/m06_cleanup.py -- --parts-blend assets/work/bodhi_parts.blend

Writes assets/work/bodhi_parts_m06.blend and assets/work/M0.6_cleanup_stats.json.
Eyes are NOT moved here: run place_eyes.py on the output afterwards (M0.4 step).
"""

import argparse
import json
import sys
from pathlib import Path

import bpy  # noqa: E402  must come before bmesh (container import-order quirk)
import bmesh
from mathutils import Vector
from mathutils.kdtree import KDTree

ARMS = [f"bodhi_arm_{k}" for k in range(5)]
BODY = "bodhi_body"
GAP_MAX = 0.20  # arm verts closer than this to the body are pulled onto it
PULL = 1.0  # full pull: arm roots land on the body surface (was 0.6, left a 5-8 cm gap)
JOIN_RADIUS = 0.14  # body verts this close to an arm root get smoothed
SMOOTH_ITERS = 6
SOLE_BAND = 0.07  # sole zone: body verts within this height of the lowest point
SOLE_NORMAL_MIN = -0.5  # faces pointing down by at least this (n.z)
SOLE_COLOUR = (0.82, 0.78, 0.68, 1.0)  # cream gum, change here if you want another


def argv_after_dashes():
    return sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []


def world_verts(obj):
    return [obj.matrix_world @ v.co for v in obj.data.vertices]


def reset_arm_transforms(arms):
    """Undo the M0.3 explode: that step moved each arm object 0.35 from the body centre and then saved.

    Mesh data is already in rest pose; the saved object transform is the offset that caused the gap.
    """
    for arm in arms:
        arm.location = (0.0, 0.0, 0.0)
        arm.rotation_euler = (0.0, 0.0, 0.0)
        arm.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()
    return len(arms)


def pull_arm_roots(body, arms):
    body_pts = world_verts(body)
    kd = KDTree(len(body_pts))
    for i, p in enumerate(body_pts):
        kd.insert(p, i)
    kd.balance()
    moved = 0
    for arm in arms:
        inv = arm.matrix_world.inverted()
        for v in arm.data.vertices:
            p = arm.matrix_world @ v.co
            q, _, d = kd.find(p)
            if q is None or d > GAP_MAX or d < 1e-6:
                continue
            target = p.lerp(q, PULL)
            v.co = inv @ target
            moved += 1
    return moved


def arm_root_points(arms):
    pts = []
    for arm in arms:
        for v in arm.data.vertices:
            pts.append(arm.matrix_world @ v.co)
    return pts


def smooth_join(body, root_pts):
    """Laplacian smoothing of body verts near arm roots, with a falloff toward the rim."""
    kd = KDTree(len(root_pts))
    for i, p in enumerate(root_pts):
        kd.insert(p, i)
    kd.balance()
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.ensure_lookup_table()
    weight = {}
    for v in bm.verts:
        wp = body.matrix_world @ v.co
        _, _, d = kd.find(wp)
        if d < JOIN_RADIUS:
            weight[v.index] = 1.0 - d / JOIN_RADIUS
    for _ in range(SMOOTH_ITERS):
        new = {}
        for idx, w in weight.items():
            v = bm.verts[idx]
            nbrs = [e.other_vert(v) for e in v.link_edges]
            if not nbrs:
                continue
            avg = sum((n.co for n in nbrs), Vector()) / len(nbrs)
            new[idx] = v.co.lerp(avg, 0.5 * w)
        for idx, co in new.items():
            bm.verts[idx].co = co
    bm.to_mesh(body.data)
    bm.free()
    return len(weight)


def flatten_soles(body):
    """Flatten the lowest band of the body to the sole plane (removes lace bumps), then tag sole faces."""
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.ensure_lookup_table()
    min_z = min(v.co.z for v in bm.verts)
    plane = min_z + 0.004
    band = [v for v in bm.verts if v.co.z < min_z + SOLE_BAND]
    for v in band:
        if v.co.z < plane:
            v.co.z = plane
    bm.normal_update()
    sole_faces = [
        f
        for f in bm.faces
        if all(v.co.z < min_z + SOLE_BAND for v in f.verts) and f.normal.z < SOLE_NORMAL_MIN
    ]
    bm.to_mesh(body.data)
    bm.free()
    return len(band), len(sole_faces), min_z


def assign_sole_material(body, sole_face_count_hint):
    mat = bpy.data.materials.new("gum_sole")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is not None:
        bsdf.inputs["Base Color"].default_value = SOLE_COLOUR
        bsdf.inputs["Roughness"].default_value = 0.7
    body.data.materials.append(mat)
    slot = len(body.data.materials) - 1
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.faces.ensure_lookup_table()
    min_z = min(v.co.z for v in bm.verts)
    n = 0
    for f in bm.faces:
        if all(v.co.z < min_z + SOLE_BAND + 0.004 for v in f.verts) and f.normal.z < SOLE_NORMAL_MIN:
            f.material_index = slot
            n += 1
    bm.to_mesh(body.data)
    bm.free()
    return n


def main():
    args_parser = argparse.ArgumentParser()
    args_parser.add_argument("--parts-blend", type=Path, required=True)
    args_parser.add_argument("--out", type=Path, default=Path("assets/work/bodhi_parts_m06.blend"))
    args_parser.add_argument("--stats", type=Path, default=Path("assets/work/M0.6_cleanup_stats.json"))
    args = args_parser.parse_args(argv_after_dashes())

    bpy.ops.wm.open_mainfile(filepath=str(args.parts_blend.resolve()))
    body = bpy.data.objects.get(BODY)
    arms = [bpy.data.objects.get(name) for name in ARMS]
    if body is None or any(a is None for a in arms):
        raise SystemExit("[M0.6] body or arm objects missing from parts file")

    reset_arm_transforms(arms)
    band, sole_faces_flat, min_z = flatten_soles(body)
    tagged = assign_sole_material(body, sole_faces_flat)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out.resolve()))
    stats = {
        "arms_reset_to_rest": len(arms),
        "sole_band_verts_flattened": band,
        "sole_plane_z": min_z + 0.004,
        "sole_faces_tagged": tagged,
        "sole_colour": SOLE_COLOUR,
    }
    args.stats.parent.mkdir(parents=True, exist_ok=True)
    args.stats.write_text(json.dumps(stats, indent=2))
    print("[M0.6]", json.dumps(stats))


if __name__ == "__main__":
    main()
