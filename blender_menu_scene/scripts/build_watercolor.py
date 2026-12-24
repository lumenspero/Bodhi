"""Makes the watercolor test files in watercolor/, from menu_scene_clean.blend. Needs Blender 5.3 (EEVEE).

    blender --background --factory-startup --python scripts/build_watercolor.py

It overwrites watercolor/watercolor_*.blend. Two halves:

1. On each model (the "Watercolor Wash" node group): colour becomes pigment on white paper. Darker tones
   are more layers of the same pigment, with wandering wash edges that dry darker, and pigment that pools
   unevenly. The noise is fixed to the rest pose, so it sticks to the moving arms.
2. On the finished picture (the compositor): shaky edges, pigment overflowing past the outlines, dried
   edges, paper grain and an unpainted border.

For the game: 1 is a material patch, like body-shading.ts; 2 is one post-processing pass, like ground-fog.ts.
Pigment is Beer-Lambert: seen = paper * pigment ^ density.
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
from build_crosshatch import LIGHTS, LUMA, srgb, store_rest  # noqa: E402
from build_hatch_styles import ready_to_use, share_model_maps  # noqa: E402
from eye_art import add_eye_art  # noqa: E402
from shader_nodes import F, Graph, V, arrange, new_group  # noqa: E402

PAPER = (0.94, 0.915, 0.85)
# name, low, high, meaning
SLIDERS = [
    ("Pigment", 0.3, 2.5, "How much paint is on the brush: low is pale, high is rich and dark"),
    ("Colour Strength", 0.0, 2.0, "0 is grey, 1 is the texture's own colour, higher is more vivid"),
    ("Texture Detail", 0.0, 1.0, "0 paints each object in one flat colour, 1 keeps all its texture"),
    ("Pooling", 0.0, 1.5, "How unevenly the paint dries across a surface"),
    ("Wash Edges", 0.0, 1.5, "Dark line where a wash dried, on the models and around them"),
    ("Edge Wander", 0.0, 1.0, "How far the edge of a shadow strays from the real one"),
    ("Overflow", 0.0, 1.0, "How much of Bodhi's colour bleeds out past his outline"),
    ("Overflow Reach", 0.2, 2.0, "How far it bleeds"),
    ("Shaky Hand", 0.0, 1.0, "Wobbles every outline, as if painted by hand"),
    ("Paper Grain", 0.0, 1.0, "Paint settling into the texture of the paper"),
    ("Paper Border", 0.0, 1.0, "Leaves the edge of the picture unpainted"),
    ("Night", 0.0, 1.0, "Sinks the whole painting into a dark, cold wash. The eyes stay lit"),
    ("Dark Arms", 0.0, 1.0, "Paints the arms nearly black, with a thin red light along their edges"),
    ("Spectral Outline", 0.0, 1.5, "Glowing outline that bleeds off the arms"),
    ("Outline Reach", 0.3, 2.5, "How far the glow travels from the arms"),
    ("Outline Rise", 0.0, 1.5, "How strongly it drifts upward, like the game's arm smoke"),
    ("Outline Rings", 0.0, 1.0, "Extra outlines echoing further out"),
]
SPECTRAL = (1.0, 0.085, 0.05)
NAMES = [s[0] for s in SLIDERS]
LOOKS = {
    "1_light_wash": (0.7, 1.0, 0.25, 0.6, 0.6, 0.4, 0.25, 0.7, 0.3, 0.5, 0.6, 0, 0, 0, 1, 0.6, 0.5),
    "2_wet_overflow": (1.1, 1.3, 0.25, 1.0, 0.8, 0.7, 0.9, 1.4, 0.5, 0.5, 0.5, 0, 0, 0, 1, 0.6, 0.5),
    "3_dark_and_moody": (1.7, 1.15, 0.25, 0.9, 0.9, 0.5, 0.6, 1.0, 0.35, 0.6, 0.15, 0, 0, 0, 1, 0.6, 0.5),
    "4_spectral_night": (1.5, 1.2, 0.25, 1.0, 0.9, 0.6, 0.0, 1.0, 0.35, 0.55, 0.0, 0.85, 0.9, 1.0, 1.0, 0.8, 0.7),
    "5_spectral_dusk": (1.6, 1.2, 0.25, 1.0, 0.9, 0.6, 0.35, 1.2, 0.4, 0.55, 0.45, 0.45, 0.75, 1.0, 1.3, 0.8, 0.8),
}


def add_sliders(scene: bpy.types.Scene, values: tuple[float, ...]) -> None:
    for (name, low, high, text), value in zip(SLIDERS, values):
        scene[name] = float(value)
        scene.id_properties_ui(name).update(
            min=low, max=high, soft_min=low, soft_max=high, default=float(value), description=text, subtype="FACTOR")


# --- on the models --------------------------------------------------------------------------


def wash_group() -> bpy.types.NodeTree:
    key = LIGHTS["key"]
    full = sum(c * key["intensity"] / math.pi * w for c, w in zip(srgb(key["colour"]), LUMA))
    g, a, out = new_group(
        "Watercolor Wash",
        [("Albedo", "Color", (0.5, 0.5, 0.5)), ("Average", "Color", (0.5, 0.5, 0.5)), ("Normal", "Vector"),
         ("Bumps", "Float", 0.5), ("Rounded", "Float", 1.0), ("Wet", "Float", 1.0), ("Arm", "Float", 0.0), ("Own Colour", "Float", 0.0)],
        [("Shader", "Shader")],
    )

    def slider(name: str) -> F:
        n = g.node("ShaderNodeAttribute", name, attribute_type="VIEW_LAYER", attribute_name=name)
        return F(g, n.outputs["Fac"])

    white = g.node("ShaderNodeBsdfDiffuse", "Light meter")
    white.inputs["Color"].default_value = (1, 1, 1, 1)
    # Only some of the surface's bumps: washes follow the big forms, not every pore.
    smooth_n = g.normalize(g.mix(V(g, g.geo.outputs["Normal"]), a["Normal"], a["Bumps"]))
    g.put(white.inputs["Normal"], smooth_n)
    meter = g.node("ShaderNodeShaderToRGB")
    g.t.links.new(white.outputs[0], meter.inputs[0])
    tone = g.clamp01(g.dot(V(g, meter.outputs[0]), LUMA) / full)

    rest = V(g, g.node("ShaderNodeAttribute", "rest_pos", attribute_name="rest_pos").outputs["Vector"])

    def noise(scale: float, detail: float, offset: float = 0.0) -> F:
        n = g.node("ShaderNodeTexNoise", noise_dimensions="3D")
        g.put(n.inputs["Vector"], rest + (offset, offset * 0.7, offset * 1.3))
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        return F(g, n.outputs[0])

    broad, fine = noise(0.55, 3.0), noise(3.2, 3.0, 7.0)
    wander = ((broad - 0.5) * 0.9 + (fine - 0.5) * 0.5) * slider("Edge Wander")
    t = tone + wander * g.clamp01(tone * 4.0 + 0.25)

    # Two shadow washes over the first, each with a dried edge just inside it.
    first, second = 1.0 - g.smoothstep(0.40, 0.47, t), 1.0 - g.smoothstep(0.13, 0.19, t)

    def dried(limit: float) -> F:
        d = (t - limit) / 0.035
        return g.exp(-1.0 * d * d)

    edges = slider("Wash Edges")
    pool = 1.0 + ((broad - 0.5) * 2.2 + (fine - 0.5) * 0.9) * slider("Pooling")
    density = (0.55 + 0.6 * first + 0.75 * second) * g.max(pool, 0.12)
    density = density + (dried(0.40) * 0.35 + dried(0.13) * 0.3) * edges
    facing = g.abs(g.dot(V(g, g.geo.outputs["Normal"]), g.incoming()))
    density = density + (1.0 - g.smoothstep(0.08, 0.4, facing)) * a["Rounded"] * 0.5 * edges

    # The texture's colour as a transparent pigment: lifted, so dark materials stay readable.
    base = g.mix(a["Average"], a["Albedo"], g.max(slider("Texture Detail"), a["Own Colour"]))
    grey = g.max(g.dot(base, LUMA), 0.0008)
    # Bodhi's clothes are black and charcoal with white laces and soles: dividing by a near-black grey would
    # blow the texture's faint tint up into purple, so his hue is pulled to neutral, as body-shading.ts does.
    own = a["Own Colour"]
    hue = g.mix(base * (1.0 / grey), g.vec(1.0, 1.0, 1.0), own * 0.93)
    value = g.mix(0.04 + 0.78 * g.pow(g.clamp01(grey), 0.42), 0.035 + 0.95 * g.pow(g.clamp01(grey), 0.52), own)
    pigment = g.mix(g.vec(1, 1, 1), hue, slider("Colour Strength") * (0.75 - 0.12 * a["Own Colour"])) * value
    pigment = g.vmath("MINIMUM", g.vmath("MAXIMUM", pigment, g.vec(0.05, 0.05, 0.05)), g.vec(0.97, 0.97, 0.97))
    # Shadows lean cool, the usual glazing colour.
    cool = g.mix(g.vec(1, 1, 1), g.mix(g.vec(0.80, 0.84, 1.0), g.vec(0.90, 0.91, 0.94), a["Own Colour"]), first)
    arm = a["Arm"] * slider("Dark Arms")
    # Bodhi himself keeps his texture (Own Colour), painted a little richer than the room around him.
    d = density * slider("Pigment") * (1.0 + arm * 1.9 + a["Own Colour"] * 0.35)
    seen = g.vec(g.pow(pigment.x, d), g.pow(pigment.y, d), g.pow(pigment.z, d)) * cool
    # The game's spectral rim, from spectral-arm.ts: a thin red light where the arm turns away.
    rim = g.pow(1.0 - facing, 3.0) * arm * (0.55 + 0.9 * broad)
    seen = seen + g.vec(*SPECTRAL) * rim
    g.put(out.inputs[0], g.emission(seen))
    for name in ("Wet", "Arm"):
        aov = g.node("ShaderNodeOutputAOV", name, aov_name=name)
        g.put(aov.inputs["Value"], a[name])
    arrange(g.t)
    return g.t


def average_colour(img: bpy.types.Image) -> tuple[float, float, float]:
    """Mean of a texture in linear light, leaving out its unused black areas."""
    px = np.empty(len(img.pixels), np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(-1, img.channels)[::37, :3]
    px = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
    used = px[px.sum(axis=1) > 0.004]
    return tuple(float(c) for c in (used if len(used) > 50 else px).mean(axis=0))


def image_behind(socket) -> bpy.types.Image | None:
    todo = [socket]
    while todo:
        for link in todo.pop().links:
            if link.from_node.type == "TEX_IMAGE":
                return link.from_node.image
            todo += list(link.from_node.inputs)
    return None


def base_texture(mat: bpy.types.Material) -> bpy.types.Image | None:
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    return image_behind(bsdf.inputs["Base Color"]) if bsdf else None


# --- on the finished picture ----------------------------------------------------------------


def picture_group(scene: bpy.types.Scene) -> None:
    t = bpy.data.node_groups.new("Watercolor Picture", "CompositorNodeTree")
    t.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    scene.compositing_node_group = t
    g = Graph(t)
    layers, out = g.node("CompositorNodeRLayers"), g.node("NodeGroupOutput")
    picture, wet = V(g, layers.outputs["Image"]), F(g, layers.outputs["Wet"])
    arms, eyes = F(g, layers.outputs["Arm"]), g.clamp01(F(g, layers.outputs["Eye"]))
    raw = picture
    body = g.clamp01(wet - arms)

    def slider(name: str, path: str = "") -> F:
        n = g.node("ShaderNodeValue", name)
        d = n.outputs[0].driver_add("default_value").driver
        d.type = "AVERAGE"  # no Python expression, so Blender never blocks it
        v = d.variables.new()
        v.targets[0].id_type, v.targets[0].id = "SCENE", scene
        v.targets[0].data_path = path or f'["{name}"]'
        return F(g, n.outputs[0])

    co = g.node("CompositorNodeImageCoordinates")
    g.t.links.new(layers.outputs["Image"], co.inputs[0])
    uniform, norm = V(g, co.outputs["Uniform"]), V(g, co.outputs["Normalized"])
    # One "unit" is a thousandth of the picture's width, so the look holds at any size.
    unit = g.node("CompositorNodeRelativeToPixel", "Thousandth of the width")
    unit.inputs["Value"].default_value = 0.001
    g.t.links.new(layers.outputs["Image"], unit.inputs["Image"])
    unit = F(g, unit.outputs[0])

    seconds = slider("Frame", "frame_current") * (1.0 / 24.0)

    def noise(scale: float, detail: float, seed: float, rise: float = 0.0, churn: float = 0.0) -> V:
        """Picture-space noise; `rise` scrolls it upward and `churn` changes its shape, per second."""
        n = g.node("ShaderNodeTexNoise", noise_dimensions="3D")
        at = uniform + (0, 0, seed)
        if rise or churn:
            at = at + g.vec(0.0, seconds * -rise, seconds * churn)
        g.put(n.inputs["Vector"], at)
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        return V(g, n.outputs["Color"])

    def push(image, amount: V):
        n = g.node("CompositorNodeDisplace")
        g.put(n.inputs["Image"], image)
        g.put(n.inputs["Displacement"], amount)
        n.inputs["Extension X"].default_value = "Extend"
        n.inputs["Extension Y"].default_value = "Extend"
        return n.outputs[0]

    def blur(image, size: F):
        n = g.node("CompositorNodeBlur")
        g.put(n.inputs["Image"], image)
        g.put(n.inputs["Size"], g.vec(size, size))
        n.inputs["Type"].default_value = "Gaussian"
        return n.outputs[0]

    # A shaky hand.
    shake = (noise(9.0, 2.0, 1.0) - (0.5, 0.5, 0.5)) * (unit * slider("Shaky Hand") * 14.0)
    picture = V(g, push(picture, shake))
    wet = F(g, push(wet, shake))

    # Overflow: wet colour spreads in uneven tongues, and stops at a dried rim.
    reach = unit * slider("Overflow Reach")
    flow = (noise(4.0, 1.0, 4.0) - (0.5, 0.5, 0.5)) * (reach * 170.0) + (noise(16.0, 3.0, 5.0) - (0.5, 0.5, 0.5)) * (reach * 45.0)
    carried = blur(push(picture * wet, flow), reach * 9.0)
    amount = F(g, blur(push(wet, flow), reach * 9.0))
    colour = V(g, carried) * (1.0 / g.max(amount, 0.02))
    dry = 1.0 - g.clamp01(wet)
    # The front stalls unevenly, so the shape has bays and fingers instead of an even halo.
    front = amount + (noise(26.0, 4.0, 8.0).x - 0.5) * 0.35 + (noise(7.0, 2.0, 11.0).x - 0.5) * 0.5
    inside = g.smoothstep(0.30, 0.345, front) * g.greater(amount, 0.015)
    rim = inside * (1.0 - g.smoothstep(0.345, 0.44, front))
    strength = slider("Overflow")
    glaze = g.mix(g.vec(1, 1, 1), colour, g.clamp01((inside * 0.42 + rim * 0.38 + inside * amount * 0.25) * strength * dry))
    picture = picture * glaze
    # And a little water runs back in, so the outline goes soft in places.
    soft = V(g, blur(picture, reach * 5.0))
    lost = g.smoothstep(0.5, 0.68, noise(3.0, 2.0, 9.0).x) * slider("Overflow") * 0.7
    picture = g.mix(picture, soft, lost)

    # Night falls over the paint, before the lights go on.
    night = slider("Night")
    corner = g.vmath("DISTANCE", norm, (0.5, 0.52, 0.0))
    gloom = g.mix(g.vec(1, 1, 1), g.vec(0.052, 0.050, 0.088), night)
    gloom = g.mix(gloom, g.vmath("MAXIMUM", gloom, g.vec(0.21, 0.21, 0.225)), body)  # moonlight finds him first
    picture = picture * gloom * (1.0 - g.smoothstep(0.25, 0.75, corner) * 0.75 * night)

    # Spectral outline: a front of red light creeping off the arms. The shape is the arms, pushed upward
    # and torn by drifting noise; it burns brightest at the skin and dries into thin lines further out.
    s_reach = unit * slider("Outline Reach")
    lift = s_reach * slider("Outline Rise")
    tear = noise(7.0, 3.0, 21.0, 0.055, 0.10) - (0.5, 0.5, 0.5)
    wisp = noise(3.2, 2.0, 31.0, 0.035, 0.05)
    drift = tear * (s_reach * 62.0) + g.vec(0.0, lift * (6.0 + 74.0 * g.smoothstep(0.40, 0.70, wisp.x)), 0.0)
    arms = F(g, push(arms, shake))
    # The glow passes behind his body, not over it.
    outside = (1.0 - g.clamp01(arms)) * (1.0 - g.clamp01(wet - arms) * 0.9)
    skin = F(g, blur(arms, unit * 2.2))
    near = F(g, blur(push(arms, tear * (s_reach * 14.0)), s_reach * 5.0))
    far = F(g, blur(push(arms, drift), s_reach * 11.0))
    ragged_far = far + (noise(24.0, 4.0, 41.0, 0.08, 0.12).x - 0.5) * 0.22

    def line(field: F, at: float, width: float) -> F:
        d = (field - at) / width
        return g.exp(-1.0 * d * d)

    # The line at the skin swells and breaks, as a loaded brush does.
    load = noise(11.0, 3.0, 51.0, 0.03, 0.10).x
    edge_light = g.smoothstep(0.06, 0.5, skin) * (0.10 + 1.25 * g.smoothstep(0.36, 0.66, load))
    veil = g.smoothstep(0.02, 0.60, near) * 0.42 + g.smoothstep(0.07, 0.62, ragged_far) * 0.42
    front_line = line(ragged_far, 0.17, 0.02) * g.smoothstep(0.03, 0.10, far) * (0.25 + 0.7 * load)
    rings = (line(ragged_far, 0.34, 0.022) * 0.5 + line(near, 0.10, 0.02) * 0.35) * slider("Outline Rings")
    glow = (edge_light + veil + front_line + rings) * outside * slider("Spectral Outline")
    heat = g.mix(g.vec(0.42, 0.003, 0.012), g.vec(1.0, 0.16, 0.07), g.smoothstep(0.25, 1.1, glow))
    # Light over dark paint, as a screen: it brightens the night and only tints bright paper.
    lit_by = heat * g.clamp01(glow)
    picture = picture * (1.0 - g.clamp01(glow * 1.6) * 0.85) + lit_by * (1.0 - g.dot(picture, LUMA) * 0.5)

    # Dried edges: darker wherever a colour meets a lighter one.
    around = V(g, blur(picture, unit * 3.0))
    edge = g.clamp01((g.dot(around, LUMA) - g.dot(picture, LUMA)) * 3.0)
    density = 1.0 + edge * 0.7 * slider("Wash Edges")

    # Paper: paint sits in the hollows, most visibly in the mid tones.
    grain = noise(230.0, 2.0, 2.0).x * 0.65 + noise(90.0, 2.0, 3.0).x * 0.35 - 0.5
    density = g.max(density + grain * 2.6 * slider("Paper Grain") * (1.0 - 0.6 * night), 0.05)
    p = g.vmath("MAXIMUM", picture, g.vec(0.002, 0.002, 0.002))
    picture = g.vec(g.pow(p.x, density), g.pow(p.y, density), g.pow(p.z, density))

    # The eyes stay sharp and lit, with a soft halo.
    halo = V(g, blur(raw * eyes, unit * 9.0)) * (0.35 + 0.75 * night)
    picture = picture + halo * (1.0 - eyes)
    picture = g.mix(picture, raw * (1.0 + grain * 0.35), eyes)

    # Unpainted border with a ragged, dried edge.
    b = slider("Paper Border")
    inset = g.min(g.min(norm.x, 1.0 - norm.x) * 1.78, g.min(norm.y, 1.0 - norm.y))
    ragged = inset + (noise(6.0, 5.0, 6.0).x - 0.5) * 0.16 * b
    paint = g.mix(1.0, g.smoothstep(0.055, 0.075, ragged), g.greater(b, 0.01))
    paint = g.max(paint, g.greater(ragged, 0.09 * b + 0.02) * (1.0 - g.greater(b, 0.01)))
    picture = g.mix(g.vec(1, 1, 1), picture, paint)
    lit = 1.0 + grain * 0.10 * slider("Paper Grain")
    g.put(out.inputs[0], picture * PAPER * lit)
    arrange(t)


def build(look: str) -> None:
    bpy.ops.wm.open_mainfile(filepath=str(ROOT / "menu_scene_clean.blend"))
    scene = bpy.context.scene
    scene.frame_set(1)
    share_model_maps()
    add_sliders(scene, LOOKS[look])
    for name in ("Wet", "Arm", "Eye"):
        aov = bpy.context.view_layer.aovs.add()
        aov.name, aov.type = name, "VALUE"
    wash = wash_group()
    done, averages = set(), {}
    texture_of = {m.name: base_texture(m) for m in bpy.data.materials}
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        if obj.name.startswith("eye_"):
            continue
        store_rest(obj)
        # Only Bodhi is painted wet; his throne and the room have dried.
        bodhi, throne = obj.name.startswith("bodhi"), obj.name == "metal_backdrop"
        for mat in obj.data.materials:
            if mat.name in done:
                continue
            done.add(mat.name)
            nodes = mat.node_tree.nodes
            final = next(n for n in nodes if n.type == "OUTPUT_MATERIAL")
            bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
            g = Graph(mat.node_tree)
            n = g.call(wash, Bumps=0.12 if mat.name in {"Wall", "Floor"} else 0.5, Rounded=float(bodhi or throne), Wet=float(bodhi),
                       Arm=float(mat.name.startswith("Arm")), Own_Colour=float(mat.name == "Bodhi_Body"))
            # An arm's upper half has its own small texture; it takes the hand's colour, so no seam shows.
            source = mat
            if mat.name.endswith("_Extension"):
                source = bpy.data.materials[mat.name.replace("_Extension", "_Surface")]
            average = averages.setdefault(source.name, None) or average_colour(texture_of[source.name])
            averages[source.name] = average
            n.inputs["Average"].default_value = n.inputs["Albedo"].default_value = (*average, 1.0)
            for name, src in (("Albedo", "Base Color"), ("Normal", "Normal")):
                if bsdf.inputs[src].links and not (name == "Albedo" and source is not mat):
                    g.t.links.new(bsdf.inputs[src].links[0].from_socket, n.inputs[name])
            n.location = (final.location.x, final.location.y)
            final.location.x += 320
            g.t.links.new(n.outputs[0], final.inputs["Surface"])
    add_eye_art(0.8, {"Wet": 0.0, "Arm": 0.0, "Eye": 1.0}, limit=1.0)
    picture_group(scene)
    scene.view_settings.exposure = 0.0
    # Bare paper behind everything.
    scene.world.node_tree.nodes.clear()
    g = Graph(scene.world.node_tree)
    bg = g.node("ShaderNodeBackground")
    ray = g.node("ShaderNodeLightPath")
    g.put(bg.inputs[0], g.mix(g.vec(0.002, 0.002, 0.003), g.vec(1, 1, 1), F(g, ray.outputs["Is Camera Ray"])))
    g.put(g.node("ShaderNodeOutputWorld").inputs[0], bg.outputs[0])
    for action in list(bpy.data.actions):
        if "idle_passive" not in action.name:
            bpy.data.actions.remove(action)
    ready_to_use(scene)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                area.spaces.active.shading.use_compositor = "CAMERA"
    path = ROOT / "watercolor" / f"watercolor_{look}.blend"
    path.parent.mkdir(exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    bpy.ops.file.make_paths_relative()
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    print("saved", path.name)


if __name__ == "__main__":
    for name in LOOKS:
        build(name)
