"""Arena layout: decimate a scanned model (entrance gate, dragon bell...) for the game, and render it for review.

Imports the source GLB, welds the vertices the packer split at UV seams, decimates (collapse) to a
ratio, shrinks textures larger than a size, exports a GLB for the game, and renders review images
of the source and the result from the same orthographic cameras.

Run from the repo root (Blender 5.3, headless). For another model, change --in, --out and --renders:
    blender -b -P tools/blender/decimate_entrance.py -- --in <source.glb> --out public/models/entrance.glb

Options:
    --ratio 0.05           share of triangles to keep (0.05 of 2.4M is about 120k)
    --texture-size 2048    textures larger than this are scaled down to it
    --renders DIR          review images (default renders_review, git-ignored)
    --no-source-render     skip rendering the source (it is slow at 2.4M triangles)

Review images, each from glTF +Z (the side the game assumes is the front), from -Z, and at an angle:
    source_front.png, source_back.png, result_front.png, result_back.png, result_angle.png
plus stats.json with triangle counts and file size.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="Decimate the entrance and render it for review")
    p.add_argument("--in", dest="source", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--ratio", type=float, default=0.05)
    p.add_argument("--texture-size", type=int, default=2048)
    p.add_argument("--renders", type=Path, default=Path("renders_review"))
    p.add_argument("--no-source-render", action="store_true")
    return p.parse_args(argv)


def log(message: str) -> None:
    print(f"[decimate] {message}", flush=True)


def mesh_objects() -> list[bpy.types.Object]:
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]


def triangle_count(objects: list[bpy.types.Object]) -> int:
    total = 0
    for obj in objects:
        for poly in obj.data.polygons:
            total += len(poly.vertices) - 2
    return total


def import_source(path: Path) -> list[bpy.types.Object]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    objects = mesh_objects()
    if not objects:
        raise SystemExit(f"[decimate] no meshes in {path}")
    return objects


def join(objects: list[bpy.types.Object]) -> bpy.types.Object:
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    # Bake the packer's node scale and offset into the mesh, so it is in metres-ish units at the origin.
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    return obj


def weld(obj: bpy.types.Object) -> int:
    """Merges vertices the packer split at UV seams. UVs live on face corners, so they survive."""
    size = max(obj.dimensions)
    before = len(obj.data.vertices)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=size * 1e-5)
    bpy.ops.object.mode_set(mode="OBJECT")
    return before - len(obj.data.vertices)


def decimate(obj: bpy.types.Object, ratio: float) -> None:
    mod = obj.modifiers.new("decimate", "DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)


def shrink_textures(size: int) -> list[str]:
    changed = []
    for image in bpy.data.images:
        w, h = image.size
        if w <= size and h <= size:
            continue
        scale = size / max(w, h)
        image.scale(max(1, round(w * scale)), max(1, round(h * scale)))
        image.pack()
        changed.append(f"{image.name}: {w}x{h} -> {image.size[0]}x{image.size[1]}")
    return changed


def export(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    common = dict(filepath=str(path), export_format="GLB", export_apply=True, export_yup=True)
    try:
        bpy.ops.export_scene.gltf(**common, export_image_format="WEBP")
    except TypeError:
        bpy.ops.export_scene.gltf(**common, export_image_format="AUTO")


def setup_render(resolution: int) -> None:
    scene = bpy.context.scene
    for engine in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "CYCLES"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            continue
    if scene.render.engine == "CYCLES":
        scene.cycles.samples = 32
    scene.render.resolution_x = resolution
    scene.render.resolution_y = resolution
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    world = bpy.data.worlds.new("review") if scene.world is None else scene.world
    scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    if background:
        background.inputs[0].default_value = (0.08, 0.08, 0.09, 1)
        background.inputs[1].default_value = 0.6
    for name, rotation, energy in (("key", (50, 0, 35), 3.0), ("fill", (60, 0, -140), 1.0)):
        light = bpy.data.lights.new(name, "SUN")
        light.energy = energy
        obj = bpy.data.objects.new(name, light)
        obj.rotation_euler = [math.radians(a) for a in rotation]
        scene.collection.objects.link(obj)


def bounds(objects: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    low = Vector((math.inf,) * 3)
    high = Vector((-math.inf,) * 3)
    for obj in objects:
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            low = Vector(map(min, low, world))
            high = Vector(map(max, high, world))
    return low, high


def render_views(objects: list[bpy.types.Object], directory: Path, prefix: str, views: list[str]) -> None:
    """Orthographic views. Blender's -Y is glTF +Z (the front the game assumes)."""
    scene = bpy.context.scene
    low, high = bounds(objects)
    centre = (low + high) / 2
    size = high - low
    reach = max(size) * 3
    camera_data = bpy.data.cameras.get("review") or bpy.data.cameras.new("review")
    camera_data.type = "ORTHO"
    camera = bpy.data.objects.get("review") or bpy.data.objects.new("review", camera_data)
    if camera.name not in scene.collection.objects:
        scene.collection.objects.link(camera)
    scene.camera = camera
    directions = {
        "front": Vector((0, -1, 0)),
        "back": Vector((0, 1, 0)),
        "angle": Vector((0.8, -1, 0.45)).normalized(),
    }
    for view in views:
        direction = directions[view]
        camera.location = centre + direction * reach
        camera.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
        camera_data.ortho_scale = max(size.x, size.z, size.y) * (1.15 if view != "angle" else 1.35)
        camera_data.clip_end = reach * 3
        scene.render.filepath = str((directory / f"{prefix}_{view}.png").resolve())
        bpy.ops.render.render(write_still=True)
        log(f"rendered {scene.render.filepath}")


def main() -> None:
    args = parse_args()
    args.renders.mkdir(parents=True, exist_ok=True)
    stats: dict[str, object] = {"source": str(args.source), "ratio": args.ratio}

    objects = import_source(args.source)
    obj = join(objects)
    stats["source_triangles"] = triangle_count([obj])
    log(f"source: {stats['source_triangles']:,} triangles, {tuple(round(d, 3) for d in obj.dimensions)} units")
    if not args.no_source_render:
        setup_render(1024)
        render_views([obj], args.renders, "source", ["front", "back"])

    stats["welded_vertices"] = weld(obj)
    log(f"welded {stats['welded_vertices']:,} duplicate vertices")
    decimate(obj, args.ratio)
    stats["result_triangles"] = triangle_count([obj])
    log(f"decimated to {stats['result_triangles']:,} triangles")
    stats["textures"] = shrink_textures(args.texture_size)
    for line in stats["textures"]:
        log(f"texture {line}")

    export(args.out)
    stats["out"] = str(args.out)
    stats["out_mib"] = round(args.out.stat().st_size / (1024 * 1024), 2)
    log(f"exported {args.out} ({stats['out_mib']} MiB)")

    if args.no_source_render:
        setup_render(1024)
    render_views([obj], args.renders, "result", ["front", "back", "angle"])
    (args.renders / "stats.json").write_text(json.dumps(stats, indent=2))
    log(f"review images and stats in {args.renders}")


if __name__ == "__main__":
    main()
