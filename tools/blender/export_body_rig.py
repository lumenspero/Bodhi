"""Export Bodhi's rigged body with its hurt clip (M3 body hurt), for tools/finish_body_rig.mjs.

    blender -b -P tools/blender/export_body_rig.py -- --blend assets/work/body_rig/bodhi_body_hurt.blend \\
        --out assets/work/body_rig/bodhi_body_rig_raw.glb
    node tools/finish_body_rig.mjs assets/work/body_rig/bodhi_body_rig_raw.glb <decompressed assets/work/body_rig/bodhi_body.glb> \\
        0.2 public/models/bodhi_body_rig.glb
The head_hurt action is exported as "hurt" (baked at 120 keys a second: finish_body_rig.mjs retimes it
by 24/120). Textures stay WebP; the face eye rides the head bone.
"""
import argparse
import sys

import bpy


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--blend", required=True)
    p.add_argument("--out", required=True)
    a = p.parse_args(argv)
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    rig = bpy.data.objects["bodhi_body_rig"]
    body = bpy.data.objects["bodhi_body"]
    eye = next(o for o in bpy.data.objects if o.name.startswith("eye_face"))
    act = bpy.data.actions["head_hurt"]
    act.name = "hurt"
    rig.animation_data.action = act
    for o in bpy.context.view_layer.objects:
        o.select_set(o in (rig, body, eye))
    bpy.context.view_layer.objects.active = rig
    bpy.ops.export_scene.gltf(
        filepath=a.out, export_format="GLB", use_selection=True, export_animations=True,
        export_animation_mode="ACTIONS", export_force_sampling=True, export_frame_step=1,
        export_optimize_animation_size=True, export_skins=True, export_def_bones=False, export_yup=True,
        export_apply=False, export_tangents=True, export_image_format="WEBP", export_extras=False)
    print(f"[body] exported {a.out}")


if __name__ == "__main__":
    main()
