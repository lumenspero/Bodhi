"""Rig Bodhi's body (M3 body hurt): a fixed root and a head bone, weighted like the gaze's neck band.

Input: the static body (assets/work/body_rig/bodhi_body.glb, decompressed: Blender cannot read meshopt). The
body mesh's own coordinates (glTF, y up, spanning -1..1) set the neck: GAZE.neckLow / neckHigh and
GAZE.pivot in src/game/config.ts. The head bone's joint sits on that pivot, and each vertex follows the
head by a smooth ramp over its height (NECK_LOW..NECK_HIGH, a little above the gaze's band, so the chest
stays), faded out with distance from the neck's axis below the hood (SHOULDER_*), so the shoulders,
which share the neck band's height, stay put instead of wobbling with the head. The face eye is parented to the head bone.

    blender -b -P tools/blender/rig_body.py -- --glb <bodhi_body_plain.glb> \
        --out assets/work/body_rig/bodhi_body_rig.blend
(or python3 with the bpy module). Decompress the shipped GLB first (gltf-transform, meshopt off).
"""
import argparse
import sys

import bpy
from mathutils import Vector

NECK_LOW, NECK_HIGH = 0.32, 0.44        # the head's weight ramps in over this height at the front (mesh units)
# At the back, the hood's drape rests on the upper back: the head takes over only higher up.
BACK_LOW, BACK_HIGH = 0.46, 0.60
BACK_FROM, BACK_TO = 0.0, 0.16           # depth behind the neck axis (mesh units) over which the band rises
PIVOT = (0.0, 0.3, -0.14)               # GAZE.pivot (mesh units, glTF x y z): the head bone's joint
# The shoulders sit in the neck band but further out: the head's weight fades out over this distance
# from the neck's vertical axis (mesh units), below SHOULDER_TOP. The hood reaches 0.40 at most.
SHOULDER_IN, SHOULDER_OUT, SHOULDER_TOP = 0.35, 0.45, 0.50


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--glb", required=True)
    p.add_argument("--out", required=True)
    return p.parse_args(argv)


def smooth(a, b, x):
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def main():
    a = args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a.glb)
    body = bpy.data.objects["bodhi_body"]
    eye = next(o for o in bpy.data.objects if o.name.startswith("eye_face"))
    mw = body.matrix_world
    # glTF (x, y, z) -> Blender (x, -z, y), then the node's transform.
    pivot = mw @ Vector((PIVOT[0], -PIVOT[2], PIVOT[1]))
    top = max((mw @ v.co).z for v in body.data.vertices)

    arm_data = bpy.data.armatures.new("bodhi_body_rig")
    rig = bpy.data.objects.new("bodhi_body_rig", arm_data)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    root = arm_data.edit_bones.new("root")
    low = min((mw @ v.co).z for v in body.data.vertices)
    root.head = Vector((pivot.x, pivot.y, low))
    root.tail = Vector((pivot.x, pivot.y, pivot.z))
    head = arm_data.edit_bones.new("head")
    head.head = pivot.copy()
    head.tail = Vector((pivot.x, pivot.y, top))
    head.parent = root
    head.use_connect = True
    bpy.ops.object.mode_set(mode="OBJECT")

    # Weights by the mesh's own height (glTF y = Blender local z), as the shader's neck band.
    g_root = body.vertex_groups.new(name="root")
    g_head = body.vertex_groups.new(name="head")
    n_head = 0
    # Mesh-local: z is height (glTF y), y is depth (glTF -z); the neck axis is at the pivot.
    ax, ay = PIVOT[0], -PIVOT[2]
    for v in body.data.vertices:
        r = ((v.co.x - ax) ** 2 + (v.co.y - ay) ** 2) ** 0.5
        shoulder = smooth(SHOULDER_IN, SHOULDER_OUT, r) * (1 - smooth(SHOULDER_TOP - 0.08, SHOULDER_TOP, v.co.z))
        back = smooth(BACK_FROM, BACK_TO, v.co.y - ay)  # 0 at the neck axis and in front, 1 at the back
        low = NECK_LOW + (BACK_LOW - NECK_LOW) * back
        high = NECK_HIGH + (BACK_HIGH - NECK_HIGH) * back
        w = smooth(low, high, v.co.z) * (1 - shoulder)
        if w < 1:
            g_root.add([v.index], 1 - w, "REPLACE")
        if w > 0:
            g_head.add([v.index], w, "REPLACE")
            n_head += 1
    mod = body.modifiers.new("rig", "ARMATURE")
    mod.object = rig
    # Keep the body's world transform; parent it to the rig without moving it.
    body.parent = rig
    body.matrix_parent_inverse = rig.matrix_world.inverted()

    # The face eye rides the head bone, keeping where it is.
    world = eye.matrix_world.copy()
    eye.parent = rig
    eye.parent_type = "BONE"
    eye.parent_bone = "head"
    eye.matrix_world = world
    bpy.context.view_layer.update()
    print(f"[rig] pivot {tuple(round(c, 4) for c in pivot)}, top {top:.3f}, low {low:.3f}; "
          f"{n_head} of {len(body.data.vertices)} vertices follow the head; eye on the head bone")
    bpy.ops.wm.save_as_mainfile(filepath=a.out)
    print(f"[rig] wrote {a.out}")


if __name__ == "__main__":
    main()
