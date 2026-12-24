"""Finish the shoulder figure for the game: eyes, materials, GLB export, compression.

Input is the figure_shoulders blend (body + bodhi_arm_0..4, arms at rest, shoulders built).
Eyes come from the committed GLBs at their existing positions: the palm points and the hood
void did not move, and the arm surfaces still sit within about 3 mm of them.

Materials:
  body: body_v2 bake (the new body's own atlas)
  arms: the M0.2 atlas (the arms keep their original UVs)
  eyes: the emissive eye material from the committed GLBs

Run:  blender -b -P finish_figure.py -- --blend <blend> --old-models <dir> --body-tex <dir>
      --arm-tex <dir> --raw-dir <dir> --out-dir <dir>
"""

import argparse
import re
import shutil
import subprocess
import sys
from pathlib import Path

import bpy
import bmesh

PARTS = ["bodhi_body"] + [f"bodhi_arm_{i}" for i in range(5)]
EYE_OWNER = re.compile(r"^eye_(?:arm_(\d)|face)_")


def args_from_cli():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--blend", required=True)
    p.add_argument("--old-models", required=True)
    p.add_argument("--body-tex", required=True)
    p.add_argument("--arm-tex", required=True)
    p.add_argument("--raw-dir", required=True)
    p.add_argument("--out-dir", required=True)
    return p.parse_args(argv)


def surface_material(name, tex_dir):
    colour = Path(tex_dir) / "bodhi_body_color.png"
    normal = Path(tex_dir) / "bodhi_body_normal.png"
    for path in (colour, normal):
        if not path.exists():
            raise SystemExit(f"missing texture: {path}")
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.6
    col = nodes.new("ShaderNodeTexImage")
    col.image = bpy.data.images.load(str(colour.resolve()), check_existing=True)
    col.image.colorspace_settings.name = "sRGB"
    links.new(col.outputs["Color"], bsdf.inputs["Base Color"])
    nrm = nodes.new("ShaderNodeTexImage")
    nrm.image = bpy.data.images.load(str(normal.resolve()), check_existing=True)
    nrm.image.colorspace_settings.name = "Non-Color"
    nmap = nodes.new("ShaderNodeNormalMap")
    links.new(nrm.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def import_old_eyes(models_dir):
    """Import the eye meshes from the committed GLBs, keeping names, transforms and material."""
    found = {}
    for name in PARTS:
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str((Path(models_dir) / f"{name}.glb").resolve()))
        new = [o for o in bpy.data.objects if o not in before]
        for obj in new:
            if obj.name.startswith("eye_") and obj.type == "MESH":
                found[obj.name] = obj
            else:
                bpy.data.objects.remove(obj, do_unlink=True)
    return found


def export_part(objects, path):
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


def triangulate(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.shade_smooth()


def compress(raw, final):
    npx = shutil.which("npx")
    if npx is None:
        raise SystemExit("npx not found")
    final.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [npx, "--yes", "@gltf-transform/cli", "optimize", str(raw), str(final),
         "--compress", "meshopt", "--texture-compress", "webp"],
        check=True,
    )


def main():
    a = args_from_cli()
    bpy.ops.wm.open_mainfile(filepath=str(Path(a.blend).resolve()))

    for o in bpy.data.objects:
        if o.name.startswith("eye_"):
            bpy.data.objects.remove(o, do_unlink=True)

    eyes = import_old_eyes(a.old_models)
    print("[finish] eyes:", sorted(eyes))

    body_mat = surface_material("bodhi_body_surface", a.body_tex)
    arm_mat = surface_material("bodhi_surface", a.arm_tex)

    raw_dir, out_dir = Path(a.raw_dir), Path(a.out_dir)
    for name in PARTS:
        part = bpy.data.objects.get(name)
        if part is None:
            raise SystemExit(f"part missing: {name}")
        triangulate(part)
        part.data.materials.clear()
        part.data.materials.append(body_mat if name == "bodhi_body" else arm_mat)

        owner = None if name == "bodhi_body" else int(name.rsplit("_", 1)[1])
        mine = []
        for ename, eobj in eyes.items():
            m = EYE_OWNER.match(ename)
            if not m:
                continue
            if (owner is None and m.group(1) is None) or (owner is not None and m.group(1) == str(owner)):
                mine.append(eobj)
        for e in mine:
            e.hide_set(False)
        raw = raw_dir / f"{name}.glb"
        export_part([part, *mine], raw)
        compress(raw, out_dir / f"{name}.glb")
        print(f"[finish] {name}: eyes {[e.name for e in mine]}")

    print("[finish] done")


if __name__ == "__main__":
    main()
