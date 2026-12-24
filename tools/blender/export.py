"""M0.5 export: split parts + eyes -> meshopt GLBs for the game.

Run from the repo root (Blender headless):
    blender -b -P tools/blender/export.py -- --parts-blend assets/work/bodhi_parts_eyes.blend

Outputs (default):
    public/models/bodhi_body.glb, public/models/bodhi_arm_0..4.glb   (meshopt, webp textures)
    assets/work/export_raw/*.glb        intermediate, uncompressed
    docs/progress/M0.5_inspect_*.txt    gltf-transform inspect output (evidence)
    assets/work/M0.5_export_stats.json  sizes and triangle counts

Only the body and the five arms are exported. The parts file also holds the
bodhi_body_lo / bodhi_body_lp full-body copies; they are never selected here.
Each arm carries its own eyes (eye_arm_<k>_<i>); the body carries eye_face_<i>.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import bpy
import bmesh

PART_NAMES = ["bodhi_body"] + [f"bodhi_arm_{k}" for k in range(5)]
MAX_FILE_MIB = 25.0      # Cloudflare Pages per-file limit
TARGET_FILE_MIB = 5.0    # plan target for each GLB
EYE_OWNER = re.compile(r"^eye_(?:arm_(\d)|face)_")


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--parts-blend", type=Path, default=Path("assets/work/bodhi_parts_eyes.blend"))
    p.add_argument("--textures-dir", type=Path, default=Path("assets/work/textures"))
    p.add_argument("--out-dir", type=Path, default=Path("public/models"))
    p.add_argument("--raw-dir", type=Path, default=Path("assets/work/export_raw"))
    p.add_argument("--inspect-dir", type=Path, default=Path("docs/progress"))
    p.add_argument("--stats", type=Path, default=Path("assets/work/M0.5_export_stats.json"))
    p.add_argument("--skip-compress", action="store_true", help="export raw GLBs only")
    return p.parse_args(argv)


def surface_material(textures: Path) -> bpy.types.Material:
    """Baked colour + tangent normal from M0.2, shared by body and arms (same UV atlas)."""
    colour = textures / "bodhi_body_color.png"
    normal = textures / "bodhi_body_normal.png"
    for path in (colour, normal):
        if not path.exists():
            raise SystemExit(f"[M0.5] missing baked texture: {path}")
    mat = bpy.data.materials.new("bodhi_surface")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.6
    col = nodes.new("ShaderNodeTexImage")
    col.image = bpy.data.images.load(str(colour.resolve()), check_existing=True)
    col.image.colorspace_settings.name = "sRGB"
    links.new(col.outputs["Color"], bsdf.inputs["Base Color"])
    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = bpy.data.images.load(str(normal.resolve()), check_existing=True)
    nrm_tex.image.colorspace_settings.name = "Non-Color"
    nmap = nodes.new("ShaderNodeNormalMap")
    links.new(nrm_tex.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def select_for_export(part_name: str) -> list[bpy.types.Object]:
    part = bpy.data.objects.get(part_name)
    if part is None:
        raise SystemExit(f"[M0.5] part missing from parts file: {part_name}")
    owner_index = int(part_name.rsplit("_", 1)[1]) if part_name.startswith("bodhi_arm_") else None
    eyes = []
    for obj in bpy.data.objects:
        m = EYE_OWNER.match(obj.name)
        if not m:
            continue
        if (owner_index is None and m.group(1) is None) or (owner_index is not None and m.group(1) == str(owner_index)):
            eyes.append(obj)
    return [part, *eyes]


def export_glb(objects: list[bpy.types.Object], path: Path) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(path.resolve()),
        export_format="GLB",
        use_selection=True,
        export_image_format="AUTO",
        export_materials="EXPORT",
        export_normals=True,
        export_tangents=True,
        export_texcoords=True,
    )


def triangulate(obj: bpy.types.Object) -> None:
    """Triangulate so Blender can write tangents for the normal map (exporter warns otherwise)."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.shade_smooth()


def triangles(objects: list[bpy.types.Object]) -> int:
    total = 0
    for obj in objects:
        if obj.type == "MESH":
            total += sum(len(p.vertices) - 2 for p in obj.data.polygons)
    return total


def compress(raw: Path, final: Path) -> None:
    """Meshopt + webp via gltf-transform (Blender's exporter cannot write meshopt)."""
    npx = shutil.which("npx")
    if npx is None:
        raise SystemExit("[M0.5] npx not found: install Node.js, or rerun with --skip-compress")
    final.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [npx, "--yes", "@gltf-transform/cli", "optimize", str(raw), str(final),
         "--compress", "meshopt", "--texture-compress", "webp"],
        check=True,
    )


def inspect(path: Path, out: Path) -> None:
    npx = shutil.which("npx")
    if npx is None:
        return
    with out.open("w", encoding="utf-8") as fh:
        subprocess.run([npx, "--yes", "@gltf-transform/cli", "inspect", str(path)], check=True, stdout=fh)


def main() -> None:
    args = parse_args()
    bpy.ops.wm.open_mainfile(filepath=str(args.parts_blend.resolve()))
    surface = surface_material(args.textures_dir)
    stats: dict[str, object] = {"parts": {}, "max_file_mib": MAX_FILE_MIB, "target_file_mib": TARGET_FILE_MIB}

    for name in PART_NAMES:
        objects = select_for_export(name)
        part = objects[0]
        triangulate(part)
        # Slot 0 takes the baked surface; extra slots from M0.6 (gum_sole, hoodie_patch) are kept.
        if len(part.data.materials) == 0:
            part.data.materials.append(surface)
        else:
            part.data.materials[0] = surface
        raw = args.raw_dir / f"{name}.glb"
        export_glb(objects, raw)
        entry: dict[str, object] = {
            "tris": triangles([part]),
            "eyes": [o.name for o in objects[1:]],
            "raw_mib": round(raw.stat().st_size / 2**20, 3),
        }
        if not args.skip_compress:
            final = args.out_dir / f"{name}.glb"
            compress(raw, final)
            size = final.stat().st_size / 2**20
            entry["final_mib"] = round(size, 3)
            entry["within_pages_limit"] = size < MAX_FILE_MIB
            entry["within_target"] = size < TARGET_FILE_MIB
            inspect(final, args.inspect_dir / f"M0.5_inspect_{name}.txt")
        stats["parts"][name] = entry
        print(f"[M0.5] {name}: {entry}")

    args.stats.parent.mkdir(parents=True, exist_ok=True)
    args.stats.write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[M0.5] stats: {args.stats}")


if __name__ == "__main__":
    main()
