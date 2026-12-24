"""Makes menu_scene_crosshatch_sliders.blend from menu_scene_clean.blend. Needs Blender 5.3 (EEVEE).

    blender --background --factory-startup --python scripts/build_crosshatch.py

Shadows are drawn as ink lines fixed to the surface. Each hatch layer is a set of parallel planes
cutting through the model in its rest pose, so lines follow the animation and cross no UV seams.
For the game: rest_pos is the `position` attribute before skinning (times the figure's scale),
rest_nrm is `normal`, and the tone is N.L times the shadow map, which replaces Shader to RGB.

The controls are sliders on the scene: Properties editor > Scene tab > Custom Properties. The
materials read them as attributes, so moving one does not rebuild any material.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
from shader_nodes import F, Graph, V, arrange, new_group  # noqa: E402

LIGHTS = json.loads((ROOT / "data" / "scene_data.json").read_text())["config"]["LIGHTS"]
LUMA = (0.2126, 0.7152, 0.0722)

# name, value, low, high, meaning
SETTINGS = [
    ("Hatch Spacing", 0.15, 0.06, 0.4, "Metres between lines. Low is fine, high is bold"),
    ("Hatch Width", 0.24, 0.05, 0.45, "Thickest line, as a share of the spacing"),
    ("Hatch Amount", 0.62, 0.0, 0.9, "How far the hatching reaches from shadow into light"),
    ("Hatch Wobble", 0.25, 0.0, 0.8, "0 is ruler-straight, higher is hand-drawn"),
    ("Ink Strength", 0.95, 0.0, 1.0, "Opacity of the lines"),
    ("Shadow Brightness", 0.6, 0.0, 1.0, "Colour left in the shadows, under the ink"),
    ("Dark Cloth Lift", 0.05, 0.0, 0.3, "Lightens very dark materials in shadow, so ink shows on them"),
]
INK = (0.0012, 0.0008, 0.0010)
REFERENCE_DISTANCE = 20.0  # metres; the spacing doubles each time the distance does
# Where layers 2 and 3 start, as a share of Hatch Amount.
LAYER_START = (1.0, 0.55, 0.2)
# One plane direction per layer, chosen so floors, walls and side faces all get lines.
DIRECTIONS = [(0.62, 0.42, 0.66), (-0.66, 0.38, 0.65), (0.10, -0.75, 0.65)]


def srgb(c: int) -> list[float]:
    vals = [((c >> s) & 255) / 255 for s in (16, 8, 0)]
    return [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in vals]


def group_settings() -> bpy.types.NodeTree:
    """Reads the scene's sliders."""
    g, _, out = new_group("Crosshatch Settings", [], [(n, "Float") for n, *_ in SETTINGS] + [("Ink", "Color")])
    for i, name in enumerate([n for n, *_ in SETTINGS] + ["Ink Colour"]):
        n = g.node("ShaderNodeAttribute", name, attribute_type="VIEW_LAYER", attribute_name=name)
        n.location = (-300, -190 * i)
        colour = name == "Ink Colour"
        g.t.links.new(n.outputs["Color" if colour else "Fac"], out.inputs["Ink" if colour else name])
    return g.t


def add_sliders(scene: bpy.types.Scene) -> None:
    for name, value, low, high, text in SETTINGS:
        scene[name] = value
        scene.id_properties_ui(name).update(
            min=low, max=high, soft_min=low, soft_max=high, default=value, description=text, subtype="FACTOR")
    scene["Ink Colour"] = INK
    scene.id_properties_ui("Ink Colour").update(min=0.0, max=1.0, default=INK, subtype="COLOR", description="Colour of the lines")


def group_layer() -> bpy.types.NodeTree:
    """One set of parallel lines. Dark 0 draws nothing; 1 draws the widest line."""
    g, a, out = new_group(
        "Hatch Layer",
        [
            ("Position", "Vector"), ("Normal", "Vector"), ("Direction", "Vector", (1, 0, 0)),
            ("Spacing", "Float", 0.1), ("Level", "Float"), ("Width", "Float", 0.4),
            ("Wander", "Float"), ("Dark", "Float"),
        ],
        [("Ink", "Float")],
    )
    d = g.normalize(a["Direction"])
    # How far apart the planes look on this face: 1 when they cut it square, 0 when they lie flat.
    n_d = g.dot(g.normalize(a["Normal"]), d)
    slope = g.sqrt(g.max(1.0 - n_d * n_d, 0.0001))
    along = g.dot(a["Position"], d) / a["Spacing"] + a["Wander"]

    # Two octaves: every other line thins away as the level nears the next doubling.
    step = g.pow(2.0, g.floor(a["Level"]))
    part = g.fract(a["Level"])

    def lines(coord: F, width: F) -> F:
        off = g.abs(g.fract(coord) - 0.5) * 2.0  # 1 on the line's centre, 0 halfway between
        return g.smoothstep(1.0 - width - 0.05, 1.0 - width + 0.05, off) * g.greater(width, 0.02)

    width = a["Width"] * g.sqrt(g.clamp01(a["Dark"])) * slope
    fine = lines(along / step + 0.5, width * (1.0 - part))
    coarse = lines(along / (step * 2.0) + 0.5, width * (0.5 + 0.5 * part))
    ink = g.max(fine, coarse) * g.smoothstep(0.12, 0.35, slope)
    g.put(out.inputs[0], ink)
    arrange(g.t)
    return g.t


def group_crosshatch(settings, layer) -> bpy.types.NodeTree:
    key = LIGHTS["key"]
    key_rgb = [c * key["intensity"] / math.pi for c in srgb(key["colour"])]
    full = sum(c * w for c, w in zip(key_rgb, LUMA))
    g, a, out = new_group(
        "Crosshatch",
        [("Shader", "Shader"), ("Albedo", "Color", (0.5, 0.5, 0.5)), ("Normal", "Vector")],
        [("Shader", "Shader"), ("Ink Mask", "Float"), ("Tone", "Float")],
    )
    s = {k.name: F(g, k) for k in g.call(settings).outputs}

    def to_rgb(shader) -> V:
        n = g.node("ShaderNodeShaderToRGB")
        g.t.links.new(shader, n.inputs[0])
        return V(g, n.outputs[0])

    # Tone: how much light reaches a white surface here, cast shadows included. 1 is fully lit.
    white = g.node("ShaderNodeBsdfDiffuse", "Light meter")
    white.inputs["Color"].default_value = (1, 1, 1, 1)
    g.put(white.inputs["Normal"], a["Normal"])
    tone = g.clamp01(g.dot(to_rgb(white.outputs[0]), LUMA) / full)

    def attr(name: str) -> V:
        return V(g, g.node("ShaderNodeAttribute", name, attribute_name=name).outputs["Vector"])

    pos, nrm = attr("rest_pos"), attr("rest_nrm")
    # One noise lookup, shared by all three layers.
    noise = g.node("ShaderNodeTexNoise", noise_dimensions="3D")
    g.put(noise.inputs["Vector"], pos)
    noise.inputs["Scale"].default_value = 2.2
    noise.inputs["Detail"].default_value = 1.0
    wander = (F(g, noise.outputs[0]) - 0.5) * s["Hatch Wobble"] * 4.0
    dist = F(g, g.node("ShaderNodeCameraData").outputs["View Distance"])
    level = g.math("LOGARITHM", g.max(dist / REFERENCE_DISTANCE, 0.01), 2.0)
    ink = None
    for i, direction in enumerate(DIRECTIONS, 1):
        limit = s["Hatch Amount"] * LAYER_START[i - 1]
        dark = g.clamp01((limit - tone) / g.max(limit, 0.001))
        n = g.call(layer, f"Layer {i}", Position=pos, Normal=nrm, Direction=direction, Spacing=s["Hatch Spacing"],
                   Level=level, Width=s["Hatch Width"], Wander=wander, Dark=dark)
        part = F(g, n.outputs[0])
        ink = part if ink is None else g.max(ink, part)
    ink = ink * s["Ink Strength"]

    lift = s["Dark Cloth Lift"]
    albedo = g.vmath("MAXIMUM", a["Albedo"], g.vec(lift, lift, lift))
    fill = albedo * tuple(key_rgb) * ((1.0 - tone) * s["Shadow Brightness"])
    colour = g.mix(to_rgb(a["Shader"]) + fill, V(g, s["Ink"].s), ink)
    g.put(out.inputs["Shader"], g.emission(colour))
    g.put(out.inputs["Ink Mask"], ink)
    g.put(out.inputs["Tone"], tone)
    arrange(g.t)
    return g.t


def store_rest(obj: bpy.types.Object) -> None:
    """Saves each vertex's rest position (metres) and normal, for the hatch to follow."""
    me, count = obj.data, len(obj.data.vertices)
    pos, nrm = np.empty(count * 3, np.float32), np.empty(count * 3, np.float32)
    me.vertices.foreach_get("co", pos)
    me.vertex_normals.foreach_get("vector", nrm)
    pos, nrm = pos.reshape(-1, 3), nrm.reshape(-1, 3)
    if obj.find_armature() is None:
        world = np.array(obj.matrix_world, np.float32)
        pos = pos @ world[:3, :3].T + world[:3, 3]
        nrm = nrm @ np.linalg.inv(world[:3, :3])
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
    else:
        pos = pos * obj.matrix_world.to_scale().x
    for name, data in (("rest_pos", pos), ("rest_nrm", nrm)):
        me.attributes.new(name, "FLOAT_VECTOR", "POINT").data.foreach_set("vector", data.astype(np.float32).ravel())


def ready_to_use(scene: bpy.types.Scene) -> None:
    """Opens on the menu camera, rendered, with the sliders showing and viewport costs kept low."""
    scene.eevee.taa_samples = 4
    scene.eevee.shadow_resolution_scale = 0.5
    scene.render.preview_pixel_size = "2"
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
            elif area.type == "PROPERTIES":
                space.context = "SCENE"


def main() -> None:
    bpy.ops.wm.open_mainfile(filepath=str(ROOT / "menu_scene_clean.blend"))
    scene = bpy.context.scene
    scene.frame_set(1)
    add_sliders(scene)
    hatch = group_crosshatch(group_settings(), group_layer())
    done = set()
    for obj in scene.objects:
        if obj.type != "MESH" or obj.name.startswith("eye_"):
            continue
        store_rest(obj)
        for mat in obj.data.materials:
            if mat.name in done:
                continue
            done.add(mat.name)
            nodes = mat.node_tree.nodes
            out = next(n for n in nodes if n.type == "OUTPUT_MATERIAL")
            bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
            g = Graph(mat.node_tree)
            n = g.call(hatch, Shader=out.inputs["Surface"].links[0].from_socket)
            for name, src in (("Albedo", "Base Color"), ("Normal", "Normal")):
                if bsdf.inputs[src].links:
                    g.t.links.new(bsdf.inputs[src].links[0].from_socket, n.inputs[name])
            n.location = (out.location.x, out.location.y)
            out.location.x += 320
            g.t.links.new(n.outputs["Shader"], out.inputs["Surface"])
    scene.render.engine = "BLENDER_EEVEE"
    ready_to_use(scene)
    bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / "menu_scene_crosshatch_sliders.blend"), compress=True)
    print("saved crosshatch;", len(done), "materials")


if __name__ == "__main__":
    main()
