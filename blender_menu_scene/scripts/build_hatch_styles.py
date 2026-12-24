"""Makes one small .blend per pen style in hatching/, from menu_scene_clean.blend. Needs Blender 5.3.

    blender --background --factory-startup --python scripts/build_hatch_styles.py

It overwrites hatching/hatch_*.blend. The strokes come from textures/hatch (draw_hatch_textures.py) and
are projected from three sides onto each model's rest pose, so they stick to the moving arms.

For the game: the same PNGs work as is. rest_pos is `position` before skinning (times the figure's
scale), rest_nrm is `normal`, and the light level is N.L times the shadow map.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
from build_crosshatch import INK, LIGHTS, LUMA, srgb, store_rest  # noqa: E402
from eye_art import add_eye_art  # noqa: E402
from shader_nodes import F, Graph, V, arrange, new_group  # noqa: E402

REFERENCE_DISTANCE = 20.0  # metres; strokes double in size each time the distance does
SLIDERS = [
    ("Stroke Size", 2.0, 0.8, 5.0, "Metres covered by one repeat. Higher is bigger, bolder strokes"),
    ("Hatch Amount", 0.5, 0.2, 1.0, "How far the strokes reach from shadow into light"),
    ("Darkest Shadow", 0.85, 0.3, 1.0, "How dense the strokes get in full shadow"),
    ("Solid Black", 0.0, 0.0, 1.0, "Fills the deepest shadows with solid ink"),
    ("Paper White", 0.0, 0.0, 1.0, "0 keeps the scene's colours, 1 is ink on white paper"),
    ("Outline", 0.0, 0.0, 1.0, "Ink along the edges of rounded shapes"),
    ("Shadow Brightness", 0.7, 0.0, 1.0, "Colour left in the shadows, under the ink"),
    ("Dark Cloth Lift", 0.1, 0.0, 0.3, "Lightens very dark materials, so ink shows on them"),
]


def add_sliders(scene: bpy.types.Scene) -> None:
    for name, value, low, high, text in SLIDERS:
        scene[name] = value
        scene.id_properties_ui(name).update(
            min=low, max=high, soft_min=low, soft_max=high, default=value, description=text, subtype="FACTOR")
    scene["Ink Colour"] = INK
    scene.id_properties_ui("Ink Colour").update(min=0.0, max=1.0, default=INK, subtype="COLOR", description="Colour of the ink")


def hatch_group(texture: bpy.types.Image, contour: bool) -> bpy.types.NodeTree:
    key = LIGHTS["key"]
    key_rgb = [c * key["intensity"] / math.pi for c in srgb(key["colour"])]
    full = sum(c * w for c, w in zip(key_rgb, LUMA))
    g, a, out = new_group(
        "Pen Hatch",
        [("Shader", "Shader"), ("Albedo", "Color", (0.5, 0.5, 0.5)), ("Normal", "Vector")],
        [("Shader", "Shader")],
    )

    def slider(name: str, output: str = "Fac"):
        n = g.node("ShaderNodeAttribute", name, attribute_type="VIEW_LAYER", attribute_name=name)
        return (V if output == "Color" else F)(g, n.outputs[output])

    def attr(name: str, output: str = "Vector"):
        n = g.node("ShaderNodeAttribute", name, attribute_name=name)
        return (F if output == "Fac" else V)(g, n.outputs[output])

    def to_rgb(shader) -> V:
        n = g.node("ShaderNodeShaderToRGB")
        g.t.links.new(shader, n.inputs[0])
        return V(g, n.outputs[0])

    # How much light reaches a white surface here, cast shadows included: 1 is fully lit.
    white = g.node("ShaderNodeBsdfDiffuse", "Light meter")
    white.inputs["Color"].default_value = (1, 1, 1, 1)
    g.put(white.inputs["Normal"], a["Normal"])
    tone = g.clamp01(g.dot(to_rgb(white.outputs[0]), LUMA) / full)
    dark = g.clamp01(1.0 - tone / slider("Hatch Amount")) * slider("Darkest Shadow")

    # Two sizes of stroke, crossfaded with distance so far surfaces do not clog.
    dist = F(g, g.node("ShaderNodeCameraData").outputs["View Distance"])
    level = g.math("LOGARITHM", g.max(dist / REFERENCE_DISTANCE, 0.01), 2.0)
    step, part = g.pow(2.0, g.floor(level)), g.fract(level)
    p, n = attr("rest_pos"), attr("rest_nrm")
    if contour:
        across = attr("contour", "Fac")
        faces = [(p.x + p.y, across)]
        weights = [None]
    else:
        faces = [(p.y, p.z), (p.x, p.z), (p.x, p.y)]
        raw = [g.pow(g.abs(c), 14.0) for c in (n.x, n.y, n.z)]
        total = g.max(raw[0] + raw[1] + raw[2], 0.00001)
        weights = [r / total for r in raw]

    def ink_at(scale: F) -> F:
        ink = None
        for (u, v), w in zip(faces, weights):
            texel = g.image(texture, g.vec(u / scale, v / scale), "Strokes").x
            hit = g.clamp01((dark - texel) / 0.08 + 0.5) * g.greater(dark, 0.02)
            hit = hit if w is None else hit * w
            ink = hit if ink is None else ink + hit
        return ink

    size = slider("Stroke Size")
    ink = g.mix(ink_at(size * step), ink_at(size * step * 2.0), g.smoothstep(0.35, 0.65, part))
    ink = g.max(ink, g.smoothstep(0.75, 0.9, dark / g.max(slider("Darkest Shadow"), 0.01)) * slider("Solid Black"))
    facing = g.abs(g.dot(V(g, g.geo.outputs["Normal"]), g.incoming()))
    edge = 0.45 * slider("Outline") * attr("outlined", "Fac")
    ink = g.max(ink, 1.0 - g.smoothstep(edge * 0.75, edge + 0.001, facing))

    lift = slider("Dark Cloth Lift")
    albedo = g.vmath("MAXIMUM", a["Albedo"], g.vec(lift, lift, lift))
    fill = albedo * tuple(key_rgb) * ((1.0 - tone) * slider("Shadow Brightness"))
    # 0.25 is white at the file's viewing exposure of 2 stops.
    colour = g.mix(to_rgb(a["Shader"]) + fill, g.vec(0.235, 0.23, 0.215), slider("Paper White"))
    g.put(out.inputs[0], g.emission(g.mix(colour, slider("Ink Colour", "Color"), g.clamp01(ink))))
    arrange(g.t)
    return g.t


def store_outlined(obj: bpy.types.Object) -> None:
    """Outlines suit rounded shapes; a flat floor or wall seen edge-on would turn solid black."""
    on = obj.name.startswith("bodhi") or obj.name == "metal_backdrop"
    values = np.full(len(obj.data.vertices), float(on), np.float32)
    obj.data.attributes.new("outlined", "FLOAT", "POINT").data.foreach_set("value", values)


def store_contour(obj: bpy.types.Object) -> None:
    """The coordinate contour strokes ring around: distance from the shoulder on an arm, height elsewhere."""
    me, n = obj.data, len(obj.data.vertices)
    pos = np.empty(n * 3, np.float32)
    me.attributes["rest_pos"].data.foreach_get("vector", pos)
    pos = pos.reshape(-1, 3)
    if "_ARM_S" in me.attributes:
        along = np.empty(n, np.float32)
        me.attributes["_ARM_S"].data.foreach_get("value", along)
        shoulder = pos[along >= np.quantile(along, 0.98)].mean(axis=0)
        value = np.linalg.norm(pos - shoulder, axis=1)
    else:
        value = pos[:, 2] + 0.5 * pos[:, 1]  # flat floors have no height, so depth stands in
    me.attributes.new("contour", "FLOAT", "POINT").data.foreach_set("value", value.astype(np.float32))


def share_model_maps() -> None:
    """Moves the packed model textures to files that every style shares."""
    folder = ROOT / "textures" / "models"
    folder.mkdir(parents=True, exist_ok=True)
    for img in list(bpy.data.images):
        if img.packed_file is None:
            continue
        data = bytes(img.packed_file.data)
        ext = {b"RIFF": "webp", b"\x89PNG": "png"}.get(data[:4], "jpg")
        name = "".join(c if c.isalnum() else "_" for c in img.name) + "." + ext
        path = folder / name
        path.write_bytes(data)
        shared = bpy.data.images.load(str(path))
        shared.colorspace_settings.name = img.colorspace_settings.name
        shared.alpha_mode = img.alpha_mode
        img.user_remap(shared)
        bpy.data.images.remove(img)


def ready_to_use(scene: bpy.types.Scene) -> None:
    scene.eevee.taa_samples = 8
    scene.render.preview_pixel_size = "1"  # half resolution blurs the strokes away
    for obj in scene.objects:
        if obj.type in {"ARMATURE", "EMPTY"}:
            obj.hide_set(True)
    for screen in bpy.data.screens:
        for area in screen.areas:
            space = area.spaces.active
            if area.type == "VIEW_3D":
                space.shading.type = "RENDERED"
                space.overlay.show_overlays = False
                space.region_3d.view_perspective = "CAMERA"
                space.region_3d.view_camera_zoom = 28
            elif area.type == "PROPERTIES":
                space.context = "SCENE"


def build(texture: Path) -> None:
    bpy.ops.wm.open_mainfile(filepath=str(ROOT / "menu_scene_clean.blend"))
    scene = bpy.context.scene
    scene.frame_set(1)
    share_model_maps()
    add_sliders(scene)
    img = bpy.data.images.load(str(texture))
    img.colorspace_settings.name = "Non-Color"
    contour = "contour" in texture.stem
    group = hatch_group(img, contour)
    done = set()
    for obj in scene.objects:
        if obj.type != "MESH" or obj.name.startswith("eye_"):
            continue
        store_rest(obj)
        store_outlined(obj)
        if contour:
            store_contour(obj)
        for mat in obj.data.materials:
            if mat.name in done:
                continue
            done.add(mat.name)
            nodes = mat.node_tree.nodes
            out = next(n for n in nodes if n.type == "OUTPUT_MATERIAL")
            bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
            g = Graph(mat.node_tree)
            n = g.call(group, Shader=out.inputs["Surface"].links[0].from_socket)
            for name, src in (("Albedo", "Base Color"), ("Normal", "Normal")):
                if bsdf.inputs[src].links:
                    g.t.links.new(bsdf.inputs[src].links[0].from_socket, n.inputs[name])
            n.location = (out.location.x, out.location.y)
            out.location.x += 320
            g.t.links.new(n.outputs[0], out.inputs["Surface"])
    for action in list(bpy.data.actions):  # the playing idle is enough here, and the rest are large
        if "idle_passive" not in action.name:
            bpy.data.actions.remove(action)
    add_eye_art(0.2)
    ready_to_use(scene)
    path = ROOT / "hatching" / f"hatch_{texture.stem}.blend"
    path.parent.mkdir(exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    bpy.ops.file.make_paths_relative()
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    print("saved", path.name)


if __name__ == "__main__":
    for png in sorted((ROOT / "textures" / "hatch").glob("*.png")):
        build(png)
