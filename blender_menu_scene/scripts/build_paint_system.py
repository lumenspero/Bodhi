"""Makes paint_system/bodhi_paint_system.blend: the clean scene, layered for the Paint System add-on.

Run it with Blender 5.3's Python module and the add-on's source folder:
    python scripts/build_paint_system.py <folder that contains paint_system/>

It overwrites the .blend and textures/paint/, INCLUDING anything painted there. Paint System is by
Tawan Sunflower (GPL): https://extensions.blender.org/add-ons/paint-system/
"""

from __future__ import annotations

import sys
from pathlib import Path

import bpy  # must come first: it provides bmesh
import bmesh  # isort: skip
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path[:0] = [str(HERE), sys.argv[-1]]
import paint_brush_strokes as brush  # noqa: E402
from eye_art import add_eye_art  # noqa: E402
from build_menu_scene import DATA, group_rim, linear  # noqa: E402
from build_hatch_styles import ready_to_use, share_model_maps  # noqa: E402

PAINT = ROOT / "textures" / "paint"
ARM_COLOUR = (0.0105, 0.0030, 0.0036)


def corners(me, layer: str):
    n = len(me.loops)
    uv = np.empty(n * 2, np.float32)
    me.uv_layers[layer].data.foreach_get("uv", uv)
    return uv.reshape(-1, 2)


def paint_uvs(obj) -> None:
    """A second UV map to paint on: the first, unless its layout repeats or is scaled in the material."""
    me = obj.data
    uv = corners(me, me.uv_layers[0].name).copy()
    slot = np.empty(len(me.polygons), np.int32)
    me.polygons.foreach_get("material_index", slot)
    sizes = np.empty(len(me.polygons), np.int32)
    me.polygons.foreach_get("loop_total", sizes)
    of_loop = np.repeat(slot, sizes)
    for i, mat in enumerate(me.materials):
        use = of_loop == i
        mapping = next((n for n in mat.node_tree.nodes if n.type == "MAPPING"), None)
        if mapping:  # glTF texture transform: scale, then move
            uv[use] = uv[use] * mapping.inputs["Scale"].default_value[:2] + np.array(mapping.inputs["Location"].default_value[:2])
        elif mat.name.endswith("_Extension"):
            low, high = uv[use].min(0), uv[use].max(0)
            uv[use] = 0.01 + 0.98 * (uv[use] - low) / (high - low)
    layer = me.uv_layers.new(name="PaintUV")
    layer.data.foreach_set("uv", uv.astype(np.float32).ravel())
    me.uv_layers.active = layer
    if obj.name.startswith("bodhi_"):  # the body, and the hands and forearms
        unwrap(obj, slot == 0)


def unwrap(obj, faces) -> None:
    """Bodhi's own layout is thousands of specks, many about a texel each. Unwraps them afresh, on a copy
    with its triangles joined up (the game model keeps every one separate), and copies the result back."""
    me = obj.data
    copy = me.copy()
    bm = bmesh.new()
    bm.from_mesh(copy)
    index = bm.faces.layers.int.new("source")
    for f in bm.faces:
        f[index] = f.index
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not faces[f.index]], context="FACES")
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(copy)
    bm.free()
    temp = bpy.data.objects.new("unwrap", copy)
    bpy.context.scene.collection.objects.link(temp)
    bpy.ops.object.select_all(action="DESELECT")
    temp.select_set(True)
    bpy.context.view_layer.objects.active = temp
    copy.uv_layers.active = copy.uv_layers["PaintUV"]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.004)
    bpy.ops.object.mode_set(mode="OBJECT")
    source, target = copy.uv_layers["PaintUV"].data, me.uv_layers["PaintUV"].data
    lost = set(np.nonzero(faces)[0].tolist())
    for f in copy.polygons:
        old = me.polygons[copy.attributes["source"].data[f.index].value]
        lost.discard(old.index)
        for i in f.loop_indices:
            at = copy.vertices[copy.loops[i].vertex_index].co
            j = min(old.loop_indices, key=lambda k: (me.vertices[me.loops[k].vertex_index].co - at).length_squared)
            target[j].uv = source[i].uv
    print(obj.name, "unwrapped;", len(lost), "sliver faces skipped")
    bpy.data.objects.remove(temp)
    bpy.data.meshes.remove(copy)


def sample(img, uv):
    px = np.empty(len(img.pixels), np.float32)
    img.pixels.foreach_get(px)
    w, h = img.size
    px = px.reshape(h, w, img.channels)[..., :3]
    x, y = (uv[:, 0] % 1 * w).astype(int) % w, (uv[:, 1] % 1 * h).astype(int) % h
    return brush.to_linear(px[y, x])


def colour_source(mat):
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    todo = [bsdf.inputs["Base Color"]]
    while todo:
        for link in todo.pop().links:
            if link.from_node.type == "TEX_IMAGE":
                return link.from_node.image
            todo += list(link.from_node.inputs)
    return None


def starter(obj, slot: int, size: tuple[int, int], seed: int) -> dict[str, Path]:
    me, mat = obj.data, obj.data.materials[slot]
    me.calc_loop_triangles()
    tris = [t for t in me.loop_triangles if t.material_index == slot]
    loops = np.array([t.loops[:] for t in tris])
    verts = np.array([t.vertices[:] for t in tris])
    co, no = np.empty(len(me.vertices) * 3, np.float32), np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", co)
    me.vertex_normals.foreach_get("vector", no)
    world = np.array(obj.matrix_world)
    if obj.find_armature():
        world = np.diag([*[obj.matrix_world.to_scale().x] * 3, 1.0])
    co = co.reshape(-1, 3) @ world[:3, :3].T + world[:3, 3]
    no = no.reshape(-1, 3) @ np.linalg.inv(world[:3, :3])
    uv = corners(me, "PaintUV")[loops]
    P3 = co[verts]
    area = np.linalg.norm(np.cross(P3[:, 1] - P3[:, 0], P3[:, 2] - P3[:, 0]), axis=1).sum() / 2
    hit, P, N = brush.raster(uv, P3, no[verts], size)
    P, N = P[hit], N[hit]
    ys, xs = np.nonzero(hit)
    at = (np.stack((xs, ys), 1) + 0.5) / size
    name = mat.name
    if name in {"Floor", "Wall"}:  # these scans repeat every 2 m
        repeat = {"Floor": (25, 25), "Wall": (25, 9)}[name]
        albedo = sample(colour_source(mat), at * repeat)
    elif name.endswith("_Extension"):  # one flat colour to match the painted half
        albedo = np.repeat(np.array(ARM_COLOUR, np.float32)[None], len(P), 0)
    elif name.startswith(("Arm", "Bodhi_Body")):  # new layout: look the colour up through the old one
        old = np.dstack((corners(me, me.uv_layers[0].name)[loops], np.zeros((len(loops), 3), np.float32)))
        albedo = sample(colour_source(mat), brush.raster(uv, old, no[verts], size)[1][hit][:, :2])
        if name.startswith("Arm"):
            # Near black, as the game tints them, and one colour across the join between the arm's two
            # parts. Only light and dark come from the texture: its traces of an old painted eye do not.
            grey = albedo @ (0.2126, 0.7152, 0.0722)
            shade = np.clip(np.sqrt(grey / np.median(grey)), 0.6, 1.5)[:, None]
            albedo = np.array(ARM_COLOUR, np.float32) * shade
    else:
        albedo = sample(colour_source(mat), at)
    if name == "Bodhi_Body":
        # Neutral black and charcoal, as in the game, lifted a little so the strokes show; whites stay white.
        grey = (albedo @ (0.2126, 0.7152, 0.0722))[:, None]
        albedo = np.clip((grey + (albedo - grey) * 0.08) * (1.0 + 0.9 * np.exp(-grey * 30)), 0, 0.9)
        along = np.tile((0.0, 0.0, -1.0), (len(P), 1))
    elif name.startswith("Arm"):
        s = np.empty(len(me.vertices), np.float32)
        me.attributes["_ARM_S"].data.foreach_get("value", s)
        shoulder = co[s >= np.quantile(s, 0.98)].mean(0)
        along = P - shoulder
        along /= np.linalg.norm(along, axis=1, keepdims=True)
    elif name == "Floor":
        along = np.tile((1.0, 0.0, 0.0), (len(P), 1))
    elif name == "Wall":
        along = np.stack((np.sin(P[:, 0] * 0.5 + P[:, 2] * 0.3), np.zeros(len(P)), np.cos(P[:, 0] * 0.35 - P[:, 2] * 0.6)), 1)
    else:  # the throne's strokes circle its centre
        d = P - np.array((0.0, 0.0, 5.0))
        along = np.stack((d[:, 2], np.zeros(len(P)), -d[:, 0]), 1)
        along /= np.maximum(np.linalg.norm(along, axis=1, keepdims=True), 1e-6)
    big = name in {"Floor", "Wall"}
    colour, (shadow, light) = brush.paint(P, N, albedo, along.astype(np.float32), area, 2.6 if big else 0.55 if name == "Bodhi_Body" else 1.0, seed, 0.8 if name == "Wall" else 0.35)
    files = {"Brush strokes": PAINT / f"{name}_strokes.png"}
    brush.save(files["Brush strokes"], hit, colour)
    if not big:
        files["Painted shadows"] = PAINT / f"{name}_shadows.png"
        files["Painted light"] = PAINT / f"{name}_light.png"
        brush.save(files["Painted shadows"], hit, *shadow)
        brush.save(files["Painted light"], hit, *light)
    blank = PAINT / f"{name}_my_paint.png"
    brush.Image.new("RGBA", size, (0, 0, 0, 0)).save(blank)
    files["My paint"] = blank
    print("painted", name, size, f"{area:.0f} m2", int(hit.sum()), "texels")
    return files


def add_layers(obj, slot: int, files: dict[str, Path]) -> None:
    obj.active_material_index = slot
    mat = obj.data.materials[slot]
    bpy.ops.paint_system.new_group(
        template="PBR", group_name="Painting", pbr_add_color=True, pbr_add_normal=False, add_layers=False, coord_type="UV", uv_map_name="PaintUV")
    group = mat.ps_mat_data.groups[0]
    channel = group.channels[0]
    for label, path in files.items():
        img = bpy.data.images.load(str(path))
        img.name = path.stem
        channel.create_layer(bpy.context, layer_name=label, layer_type="IMAGE", image=img, coord_type="UV", uv_map_name="PaintUV")
    # Show the paint: soften the original bumps, drop the metal, and let the colour glow a little by itself,
    # so brushwork stays readable in shadow. In the game: normalScale, metalness and emissiveMap.
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    painted = next(n for n in nodes if n.type == "GROUP" and "Color" in n.outputs)
    for socket, value in (("Metallic", 0.0), ("Roughness", 0.8), ("Specular IOR Level", 0.25)):
        for link in list(bsdf.inputs[socket].links):
            links.remove(link)
        bsdf.inputs[socket].default_value = value
    links.new(painted.outputs["Color"], bsdf.inputs["Emission Color"])
    if mat.name == "Bodhi_Body":
        # The key light is deep orange and would turn his black clothes brown. This evens it out in the
        # material, so the painted textures themselves stay neutral.
        even = nodes.new("ShaderNodeVectorMath")
        even.operation, even.name, even.label = "MULTIPLY", "Neutral light", "Neutral light"
        even.inputs[1].default_value = (0.36, 0.84, 2.6)
        bsdf.inputs["Specular IOR Level"].default_value = 0.0  # its orange sheen browns black cloth
        links.new(painted.outputs["Color"], even.inputs[0])
        links.new(even.outputs[0], bsdf.inputs["Base Color"])
    if mat.name.startswith("Arm"):  # the game's red outline (spectral-arm.ts), over the paint
        final = next(n for n in nodes if n.type == "OUTPUT_MATERIAL")
        rim, glow, both = nodes.new("ShaderNodeGroup"), nodes.new("ShaderNodeEmission"), nodes.new("ShaderNodeAddShader")
        rim.node_tree = bpy.data.node_groups.get("Rim Glow") or group_rim()
        rim.name = rim.label = "Red outline"
        rim.inputs["Colour"].default_value = (*linear(DATA["spectral"]["colour"]), 1.0)
        rim.inputs["Strength"].default_value, rim.inputs["Power"].default_value = 0.55, 2.6
        links.new(nodes.new("ShaderNodeNewGeometry").outputs["Normal"], rim.inputs["Normal"])
        links.new(rim.outputs[0], glow.inputs["Color"])
        links.new(bsdf.outputs[0], both.inputs[0])
        links.new(glow.outputs[0], both.inputs[1])
        links.new(both.outputs[0], final.inputs["Surface"])
    bsdf.inputs["Emission Strength"].default_value = 0.09
    for n in nodes:
        if n.type == "NORMAL_MAP":
            n.inputs["Strength"].default_value = 0.12 if mat.name in {"Floor", "Wall"} else 0.35
    print(mat.name, [layer.name for layer in channel.layers])


def main() -> None:
    import paint_system

    paint_system.register()
    bpy.ops.wm.open_mainfile(filepath=str(ROOT / "menu_scene_clean.blend"))
    scene = bpy.context.scene
    scene.frame_set(1)
    share_model_maps()
    jobs = [("bodhi_body", 0, (2048, 2048)), ("metal_backdrop", 0, (2048, 2048)), ("wall_back", 0, (2048, 1024)), ("floor", 0, (2048, 2048))]
    for k in range(5):
        jobs += [(f"bodhi_arm_{k}", 0, (1024, 1024)), (f"bodhi_arm_{k}", 1, (512, 1024))]
    made = {}
    for name in dict.fromkeys(j[0] for j in jobs):
        paint_uvs(bpy.data.objects[name])
    for seed, (name, slot, size) in enumerate(jobs):
        made[name, slot] = starter(bpy.data.objects[name], slot, size, seed)
    for (name, slot), files in made.items():
        obj = bpy.data.objects[name]
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        add_layers(obj, slot, files)
    for action in list(bpy.data.actions):
        if "idle_passive" not in action.name:
            bpy.data.actions.remove(action)
    add_eye_art(0.2)
    ready_to_use(scene)
    bpy.context.view_layer.objects.active = bpy.data.objects["bodhi_body"]
    path = ROOT / "paint_system" / "bodhi_paint_system.blend"
    path.parent.mkdir(exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    bpy.ops.file.make_paths_relative()
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    print("saved", path.name)


if __name__ == "__main__":
    main()
