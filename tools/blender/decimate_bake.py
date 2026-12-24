"""M0.2 — decimate the Bodhi body to budget and bake color + tangent normals onto it.

Run headless from the repo root (Blender 5.3):
    blender -b -P tools/blender/decimate_bake.py -- ^
        --src assets/source/Bodhi.glb --out-dir assets/work ^
        --target-tris 40000 --tex 4096 --render-dir docs/progress

Outputs:
    <out-dir>/bodhi_body_lp.blend
    <out-dir>/textures/bodhi_body_color.png, bodhi_body_normal.png
    <out-dir>/M0.2_bake_stats.json
    <render-dir>/M0.2_*.png  (hi vs lo comparison renders)

Arms are NOT separated here (M0.3). Eyes are NOT replaced here (M0.4).
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="M0.2 decimate + bake")
    p.add_argument("--src", required=True, type=Path)
    p.add_argument("--out-dir", required=True, type=Path)
    p.add_argument("--target-tris", type=int, default=40000)
    p.add_argument("--tex", type=int, default=4096)
    p.add_argument("--ray-dist", type=float, default=0.06, help="max bake ray distance (scene units); must exceed hi-to-lo deviation after decimation")
    p.add_argument("--cage", type=float, default=0.01, help="cage extrusion (scene units)")
    p.add_argument("--render-dir", type=Path, default=None)
    return p.parse_args(argv)


def tri_count(obj: bpy.types.Object) -> int:
    obj.data.calc_loop_triangles()
    return len(obj.data.loop_triangles)


def select_only(*objs: bpy.types.Object, active: bpy.types.Object) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = active


def import_source(path: Path) -> bpy.types.Object:
    src = path.resolve()
    if not src.is_file():
        raise SystemExit(f"source GLB not found: {src}")
    # Do not reset to factory settings: that can disable the glTF importer add-on.
    if "io_scene_gltf2" not in bpy.context.preferences.addons:
        bpy.ops.preferences.addon_enable(module="io_scene_gltf2")
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(src))
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if len(meshes) != 1:
        raise SystemExit(f"expected 1 mesh object in source, found {len(meshes)}")
    hi = meshes[0]
    select_only(hi, active=hi)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    hi.name = "bodhi_body_hi"
    return hi


def open_edge_count(obj: bpy.types.Object) -> int:
    bm = bmesh.new()
    try:
        bm.from_mesh(obj.data)
        return sum(1 for e in bm.edges if e.is_boundary)
    finally:
        bm.free()


def merge_coincident(obj: bpy.types.Object, dist: float = 1e-5) -> None:
    """Weld vertices duplicated along UV/normal seams so the decimator can collapse across them.

    The source splits vertices at seams (~179k open edges). Welding at 1e-5 scene units closes them
    without merging any real feature (the glTF positions are 16-bit quantized, ~1.2e-4 per step).
    """
    bm = bmesh.new()
    try:
        bm.from_mesh(obj.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
        bm.to_mesh(obj.data)
        obj.data.update()
    finally:
        bm.free()


def make_low(hi: bpy.types.Object, target: int, stats: dict[str, object]) -> bpy.types.Object:
    low = hi.copy()
    low.data = hi.data.copy()
    low.name = "bodhi_body_lo"
    bpy.context.collection.objects.link(low)
    select_only(low, active=low)

    stats["src_open_edges"] = open_edge_count(low)
    merge_coincident(low)
    stats["welded_open_edges"] = open_edge_count(low)
    stats["welded_tris"] = tri_count(low)

    ratio = min(1.0, target / max(tri_count(low), 1))
    mod = low.modifiers.new("Decimate", "DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=mod.name)
    # Decimation leaves flat face normals, which read as faceted under the baked normal map.
    low.data.shade_smooth()
    return low


def unwrap(low: bpy.types.Object) -> None:
    select_only(low, active=low)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.01)
    bpy.ops.object.mode_set(mode="OBJECT")


def make_low_material(low: bpy.types.Object, size: int) -> tuple[bpy.types.Node, bpy.types.Node, bpy.types.Image, bpy.types.Image]:
    color_img = bpy.data.images.new("bodhi_body_color", size, size, alpha=False)
    color_img.colorspace_settings.name = "sRGB"
    normal_img = bpy.data.images.new("bodhi_body_normal", size, size, alpha=False)
    normal_img.colorspace_settings.name = "Non-Color"

    mat = bpy.data.materials.new("bodhi_body_lp")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    color_node = nodes.new("ShaderNodeTexImage")
    color_node.image = color_img
    color_node.name = "bake_color"
    links.new(color_node.outputs["Color"], bsdf.inputs["Base Color"])

    normal_node = nodes.new("ShaderNodeTexImage")
    normal_node.image = normal_img
    normal_node.name = "bake_normal"
    nmap = nodes.new("ShaderNodeNormalMap")
    links.new(normal_node.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    low.data.materials.clear()
    low.data.materials.append(mat)
    return color_node, normal_node, color_img, normal_img


def configure_bake(scene: bpy.types.Scene, ray_dist: float, cage: float) -> None:
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    bake = scene.render.bake
    bake.use_selected_to_active = True
    bake.use_cage = False
    bake.max_ray_distance = ray_dist
    bake.cage_extrusion = cage
    bake.margin = 16
    bake.margin_type = "EXTEND"
    bake.normal_space = "TANGENT"


def bake_pass(low: bpy.types.Object, hi: bpy.types.Object, node: bpy.types.Node, nt: bpy.types.NodeTree, kind: str, samples: int) -> float:
    bpy.context.scene.cycles.samples = samples
    nt.nodes.active = node
    select_only(hi, low, active=low)
    t0 = time.perf_counter()
    if kind == "NORMAL":
        bpy.ops.object.bake(type="NORMAL", use_selected_to_active=True, normal_space="TANGENT", margin=16, max_ray_distance=bpy.context.scene.render.bake.max_ray_distance, cage_extrusion=bpy.context.scene.render.bake.cage_extrusion)
    else:
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, use_selected_to_active=True, margin=16, max_ray_distance=bpy.context.scene.render.bake.max_ray_distance, cage_extrusion=bpy.context.scene.render.bake.cage_extrusion)
    return time.perf_counter() - t0


def save_image(img: bpy.types.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.filepath_raw = str(path.resolve())
    img.file_format = "PNG"
    img.save()


def add_camera_and_light(scene: bpy.types.Scene, target: Vector, distance: float, yaw_deg: float, height: float, lens: float) -> bpy.types.Object:
    for stale in ("cam", "key"):
        if stale in bpy.data.objects:
            bpy.data.objects.remove(bpy.data.objects[stale], do_unlink=True)
    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = lens
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    yaw = math.radians(yaw_deg)
    cam.location = target + Vector((distance * math.sin(yaw), -distance * math.cos(yaw), height))
    direction = target - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam

    sun_data = bpy.data.lights.new("key", "SUN")
    sun_data.energy = 3.0
    sun = bpy.data.objects.new("key", sun_data)
    scene.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(55), 0.0, math.radians(yaw_deg + 25))
    return cam


def render_view(scene: bpy.types.Scene, out_path: Path, only: bpy.types.Object, hide: bpy.types.Object | None) -> None:
    only.hide_render = False
    if hide is not None:
        hide.hide_render = True
    scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.image_settings.file_format = "PNG"
    scene.cycles.samples = 64
    scene.render.filepath = str(out_path.resolve())
    bpy.ops.render.render(write_still=True)
    only.hide_render = False
    if hide is not None:
        hide.hide_render = False


def top_hand_target(hi: bpy.types.Object) -> Vector:
    """Centre of the highest 3% of vertices (world space): a palm-level closeup target."""
    mw = hi.matrix_world
    zs = sorted(((mw @ v.co), v.co) for v in hi.data.vertices)
    top = [p for p, _ in zs[-max(1, len(zs) // 33) :]]
    return sum(top, Vector()) / len(top)


def main() -> None:
    args = parse_args()
    out_dir: Path = args.out_dir
    tex_dir = out_dir / "textures"
    stats: dict[str, object] = {"source": str(args.src), "target_tris": args.target_tris, "tex": args.tex}

    hi = import_source(args.src)
    stats["hi_tris"] = tri_count(hi)
    stats["hi_verts"] = len(hi.data.vertices)
    print(f"[M0.2] hi-poly: {stats['hi_tris']:,} tris")

    low = make_low(hi, args.target_tris, stats)
    stats["lo_tris"] = tri_count(low)
    stats["lo_open_edges"] = open_edge_count(low)
    stats["lo_verts"] = len(low.data.vertices)
    print(f"[M0.2] low-poly: {stats['lo_tris']:,} tris")

    unwrap(low)
    color_node, normal_node, color_img, normal_img = make_low_material(low, args.tex)
    nt = low.data.materials[0].node_tree
    configure_bake(bpy.context.scene, args.ray_dist, args.cage)

    stats["bake_color_sec"] = round(bake_pass(low, hi, color_node, nt, "DIFFUSE", samples=4), 1)
    print(f"[M0.2] color bake: {stats['bake_color_sec']} s")
    stats["bake_normal_sec"] = round(bake_pass(low, hi, normal_node, nt, "NORMAL", samples=1), 1)
    print(f"[M0.2] normal bake: {stats['bake_normal_sec']} s")

    save_image(color_img, tex_dir / "bodhi_body_color.png")
    save_image(normal_img, tex_dir / "bodhi_body_normal.png")

    out_dir.mkdir(parents=True, exist_ok=True)
    blend_path = out_dir / "bodhi_body_lp.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path.resolve()))
    (out_dir / "M0.2_bake_stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[M0.2] saved {blend_path}")

    if args.render_dir is not None:
        scene = bpy.context.scene
        target = top_hand_target(hi)
        body_centre = Vector((0.0, 0.0, 0.0))
        for name, obj, hide in (("lowpoly", low, hi), ("hipoly", hi, low)):
            add_camera_and_light(scene, body_centre, distance=9.0, yaw_deg=0.0, height=1.5, lens=50)
            render_view(scene, args.render_dir / f"M0.2_{name}_front.png", obj, hide)
            add_camera_and_light(scene, target, distance=1.6, yaw_deg=20.0, height=0.2, lens=50)
            render_view(scene, args.render_dir / f"M0.2_{name}_hand_closeup.png", obj, hide)
        print(f"[M0.2] renders in {args.render_dir}")


if __name__ == "__main__":
    main()
