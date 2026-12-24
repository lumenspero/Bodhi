"""BP0.5 — export the Branch parts and bow as meshopt GLBs for the game.

Body, antlers and arrows share the body's baked atlas (M0.2, branch_body). The bow has its own atlas (branch_bow).

Run from the repo root (Blender 5.3, headless):
    blender -b -P tools/blender/export_branch.py -- --parts-blend assets/work/branch_body/branch_parts.blend --bow-blend assets/work/branch_bow/bodhi_body_lp.blend

Outputs:
    public/models/branch_body.glb, branch_antlers.glb, branch_arrows.glb, branch_bow.glb  (meshopt, webp)
    assets/work/export_raw_branch/*.glb        intermediate, uncompressed
    docs/progress/branch/BP0.5_inspect_*.txt   gltf-transform inspect output
    assets/work/branch_export_stats.json       sizes and triangle counts
Needs npx on PATH for compression; rerun with --skip-compress to write raw GLBs only.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

import bmesh
import bpy

BODY_PARTS = ["branch_body", "branch_antlers", "branch_arrows", "branch_eyes", "branch_quiver"]
BOW_NAME = "branch_bow"
TARGET_FILE_MIB = 5.0
MAX_FILE_MIB = 25.0


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="BP0.5 Branch export")
    p.add_argument("--parts-blend", type=Path, required=True)
    p.add_argument("--bow-blend", type=Path, required=True)
    p.add_argument("--body-tex", type=Path, default=Path("assets/work/branch_body/textures"))
    p.add_argument("--bow-tex", type=Path, default=Path("assets/work/branch_bow/textures"))
    p.add_argument("--out-dir", type=Path, default=Path("public/models"))
    p.add_argument("--raw-dir", type=Path, default=Path("assets/work/export_raw_branch"))
    p.add_argument("--inspect-dir", type=Path, default=Path("docs/progress/branch"))
    p.add_argument("--stats", type=Path, default=Path("assets/work/branch_export_stats.json"))
    p.add_argument("--skip-compress", action="store_true")
    return p.parse_args(argv)


def surface_material(name: str, textures: Path) -> bpy.types.Material:
    """Baked colour + tangent normal from the M0.2 bake in `textures`."""
    colour = textures / "bodhi_body_color.png"
    normal = textures / "bodhi_body_normal.png"
    for path in (colour, normal):
        if not path.exists():
            raise SystemExit(f"[BP0.5] missing baked texture: {path}")
    mat = bpy.data.materials.new(name)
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


def prepare(obj: bpy.types.Object, mat: bpy.types.Material) -> int:
    """Replace materials with the surface material, triangulate (for tangents), return triangle count."""
    obj.hide_set(False)
    obj.hide_viewport = False
    obj.hide_render = False
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.shade_smooth()
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def export_glb(obj: bpy.types.Object, path: Path) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(path.resolve()),
        use_selection=True,
        export_format="GLB",
        export_image_format="AUTO",
        export_materials="EXPORT",
        export_normals=True,
        export_tangents=True,
        export_texcoords=True,
    )


def compress(raw: Path, final: Path) -> None:
    """Meshopt + webp via gltf-transform (Blender's exporter cannot write meshopt)."""
    npx = shutil.which("npx")
    if npx is None:
        raise SystemExit("[BP0.5] npx not found: install Node.js, or rerun with --skip-compress")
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
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as fh:
        subprocess.run([npx, "--yes", "@gltf-transform/cli", "inspect", str(path)], check=True, stdout=fh)


def main() -> None:
    args = parse_args()
    stats: dict[str, object] = {"files": {}}
    exported: list[tuple[str, Path, int]] = []

    bpy.ops.wm.open_mainfile(filepath=str(args.parts_blend.resolve()))
    # A blend saved in Edit Mode reopens in Edit Mode; leave it so the mesh can be written.
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.mode == "EDIT":
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.mode_set(mode="OBJECT")
    body_mat = surface_material("branch_body_surface", args.body_tex)
    for name in BODY_PARTS:
        obj = bpy.data.objects.get(name)
        if obj is None:
            raise SystemExit(f"[BP0.5] object '{name}' not found in {args.parts_blend}")
        tris = prepare(obj, body_mat)
        raw = args.raw_dir / f"{name}.glb"
        export_glb(obj, raw)
        exported.append((name, raw, tris))

    bpy.ops.wm.open_mainfile(filepath=str(args.bow_blend.resolve()))
    hi = bpy.data.objects.get("bodhi_body_hi")
    if hi is not None:
        bpy.data.objects.remove(hi, do_unlink=True)
    bow = bpy.data.objects.get("bodhi_body_lo")
    if bow is None:
        raise SystemExit(f"[BP0.5] object 'bodhi_body_lo' not found in {args.bow_blend}")
    bow.name = BOW_NAME
    bow_mat = surface_material("branch_bow_surface", args.bow_tex)
    tris = prepare(bow, bow_mat)
    raw = args.raw_dir / f"{BOW_NAME}.glb"
    export_glb(bow, raw)
    exported.append((BOW_NAME, raw, tris))

    for name, raw, tris in exported:
        final = args.out_dir / f"{name}.glb"
        if not args.skip_compress:
            compress(raw, final)
            inspect(final, args.inspect_dir / f"BP0.5_inspect_{name}.txt")
        src = final if not args.skip_compress else raw
        size_mib = src.stat().st_size / (1024 * 1024)
        warn = None
        if size_mib > MAX_FILE_MIB:
            warn = f"over {MAX_FILE_MIB} MiB Pages limit"
        elif size_mib > TARGET_FILE_MIB:
            warn = f"over {TARGET_FILE_MIB} MiB target"
        stats["files"][name] = {
            "tris": tris,
            "raw_mib": round(raw.stat().st_size / (1024 * 1024), 3),
            "final_mib": round(size_mib, 3),
            "final_path": str(src),
            "warning": warn,
        }
        print(f"[BP0.5] {name}: {tris:,} tris, {size_mib:.2f} MiB" + (f"  WARN: {warn}" if warn else ""))

    args.stats.parent.mkdir(parents=True, exist_ok=True)
    args.stats.write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[BP0.5] stats: {args.stats}")


if __name__ == "__main__":
    main()
