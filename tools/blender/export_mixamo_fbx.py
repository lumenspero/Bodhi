"""BP0.6 — export the Branch body as FBX for Mixamo auto-rig.

Only branch_body is exported: antlers, arrows and bow are attached to bones in Three.js, not skinned.
Mixamo expects Y-up, metres, and a T-pose humanoid with no loose parts.

Run from the repo root (Blender 5.3, headless):
    blender -b -P tools/blender/export_mixamo_fbx.py -- --parts-blend assets/work/branch_body/branch_parts.blend --out assets/work/mixamo/branch_body_tpose.fbx

Then upload the FBX to Mixamo, auto-rig, and download the rigged FBX (with skin, T-pose).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import bpy


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="BP0.6 Mixamo FBX export")
    p.add_argument("--parts-blend", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--body-tex", type=Path, default=Path("assets/work/branch_body/textures"))
    return p.parse_args(argv)


def surface_material(name: str, textures: Path) -> bpy.types.Material:
    """Baked colour + tangent normal from the M0.2 bake (same as export_branch.py)."""
    colour = textures / "bodhi_body_color.png"
    normal = textures / "bodhi_body_normal.png"
    for path in (colour, normal):
        if not path.exists():
            raise SystemExit(f"[BP0.6] missing baked texture: {path}")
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


def main() -> None:
    args = parse_args()
    bpy.ops.wm.open_mainfile(filepath=str(args.parts_blend.resolve()))
    body = bpy.data.objects.get("branch_body")
    if body is None:
        raise SystemExit("[BP0.6] object 'branch_body' not found")
    for obj in list(bpy.data.objects):
        if obj.name != "branch_body":
            obj.hide_set(True)
    body.data.materials.clear()
    body.data.materials.append(surface_material("branch_body_surface", args.body_tex))
    # Set selection directly: select_all needs a valid operator context, which a headless run may not have.
    if body.mode == "EDIT":
        body.update_from_editmode()
    for obj in bpy.data.objects:
        obj.select_set(False)
    body.hide_set(False)
    body.select_set(True)
    bpy.context.view_layer.objects.active = body

    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.fbx(
        filepath=str(args.out.resolve()),
        use_selection=True,
        object_types={"MESH"},
        global_scale=1.0,
        apply_unit_scale=True,
        apply_scale_options="FBX_SCALE_NONE",
        axis_forward="-Z",
        axis_up="Y",
        bake_space_transform=True,
        add_leaf_bones=False,
        bake_anim=False,
        path_mode="COPY",
        embed_textures=True,
    )
    print(f"[BP0.6] wrote {args.out} ({args.out.stat().st_size / (1024 * 1024):.2f} MiB)")


if __name__ == "__main__":
    main()
