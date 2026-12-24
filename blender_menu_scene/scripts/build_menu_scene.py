"""Rebuilds both .blend files from this folder. Needs Blender 5.3; reads nothing outside the folder.

menu_scene_clean.blend      plain materials, no fog or post: the test bed for new shaders
menu_scene_game_look.blend  the game's current shaders as nodes, for comparison

    blender --background --factory-startup --python scripts/build_menu_scene.py

It overwrites both files, so save shader experiments under another file name.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
from shader_nodes import F, Graph, V, arrange, new_group  # noqa: E402

DATA = json.loads((ROOT / "data" / "scene_data.json").read_text())
CFG = DATA["config"]
FPS = 24
LOOP_FRAMES = 2304
# three.js (Y up) to Blender (Z up).
C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))


def linear(c: int) -> tuple[float, float, float]:
    """0xRRGGBB (sRGB) to linear RGB, as three.js does."""
    def f(v: float) -> float:
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return tuple(f(((c >> s) & 255) / 255) for s in (16, 8, 0))


def matrix(e: list[float]) -> Matrix:
    """A three.js column-major world matrix, in Blender's axes."""
    return C @ Matrix([[e[r + 4 * c] for c in range(4)] for r in range(4)]) @ C.inverted()


def load_image(path: str, data: bool = False) -> bpy.types.Image:
    img = bpy.data.images.load(str(ROOT / path), check_existing=True)
    img.colorspace_settings.name = "Non-Color" if data else "sRGB"
    return img


# --- node groups ----------------------------------------------------------------------------


def group_noise3() -> bpy.types.NodeTree:
    """Value noise in 3D (ground-fog.ts fogNoise + fogFbm)."""
    g, a, out = new_group("Fog Noise 3D", [("P", "Vector")], [("Fbm", "Float")])

    def noise(p: V) -> F:
        i, f = g.vmath("FLOOR", p), g.vmath("FRACTION", p)
        u = f * f * (g.vec(3, 3, 3) - f * 2.0)

        def corner(x: int, y: int, z: int) -> F:
            n = g.node("ShaderNodeTexWhiteNoise", noise_dimensions="3D")
            g.put(n.inputs["Vector"], i + (x, y, z))
            return F(g, n.outputs["Value"])

        def edge(y: int, z: int) -> F:
            return g.mix(corner(0, y, z), corner(1, y, z), u.x)

        return g.mix(g.mix(edge(0, 0), edge(1, 0), u.y), g.mix(edge(0, 1), edge(1, 1), u.y), u.z)

    p = a["P"]
    g.put(out.inputs["Fbm"], 0.65 * noise(p) + 0.35 * noise(p * 2.1 + (3.7, 3.7, 3.7)))
    arrange(g.t)
    return g.t


def group_atmosphere(noise: bpy.types.NodeTree) -> bpy.types.NodeTree:
    """The game's fogs, applied to a finished surface: scene fog, ground fog, wall mist, top fade."""
    fog, gf, wm, room = CFG["FOG"], CFG["GROUND_FOG"], CFG["WALL_MIST"], CFG["ROOM"]
    g, a, out = new_group(
        "Menu Atmosphere",
        [
            ("Shader", "Shader"),
            ("Scene Fog", "Float", fog["density"]),
            ("Scene Fog Colour", "Color", linear(fog["colour"])),
            ("Ground Fog", "Float", gf["density"]),
            ("Ground Fog Height", "Float", gf["height"]),
            ("Ground Fog Colour", "Color", linear(gf["colour"])),
            ("Wall Mist", "Float", wm["amount"]),
            ("Top Fade", "Float", 1.0),
            ("Time", "Float", 0.0),
        ],
        [("Shader", "Shader")],
    )
    cam = g.node("ShaderNodeCameraData")
    depth, dist = F(g, cam.outputs["View Z Depth"]), F(g, cam.outputs["View Distance"])
    pos, view = g.game_pos(), g.game_view()
    t = a["Time"] * gf["speed"]

    def fbm(p: V) -> F:
        return F(g, g.call(noise, P=p).outputs["Fbm"])

    # three.js FogExp2.
    fd = depth * a["Scene Fog"]
    shader = g.mix_shader(1.0 - g.exp(-1.0 * fd * fd), a["Shader"], g.emission(a["Scene Fog Colour"]))

    # Ground fog: march from the surface back up the view ray to the top of the layer.
    steps = 4
    height = a["Ground Fog Height"]
    span = g.min(g.max(height - pos.y, 0.0) / g.max(view.y, 0.001), g.min(dist, 30.0))
    tau = None
    for i in range(steps):
        p = pos + view * (span * ((i + 0.5) / steps))
        low = 1.0 - g.clamp01(p.y / height)
        q = g.vec(p.x, p.y * 2.0, p.z) * gf["scale"] + g.vec(t, 0.0, t * 0.6)
        part = low * low * g.smoothstep(0.3, 0.75, fbm(q))
        tau = part if tau is None else tau + part
    trans = g.exp(-1.0 * tau * a["Ground Fog"] * span / steps)
    shader = g.mix_shader(1.0 - trans, shader, g.emission(a["Ground Fog Colour"]))

    # Wall mist and the fade to darkness up the walls.
    to_wall = g.min(room["halfWidth"] - g.abs(pos.x), room["depth"] - g.abs(pos.z))
    near = 1.0 - g.smoothstep(0.0, wm["reach"], to_wall)
    q = g.vec(pos.x + pos.z, pos.y * 1.5, to_wall) * wm["scale"] + g.vec(t, t * -0.4, t * 0.3)
    drift = g.smoothstep(0.25, 0.8, fbm(q))
    low = 1.0 - g.smoothstep(0.0, wm["height"], pos.y)
    mist = g.clamp01(a["Wall Mist"] * near * (0.35 + 0.65 * low) * drift)
    shader = g.mix_shader(mist, shader, g.emission(a["Ground Fog Colour"]))
    dark = g.smoothstep(wm["fadeStart"], wm["fadeEnd"], pos.y) * near * a["Top Fade"]
    shader = g.mix_shader(dark, shader, g.emission(a["Scene Fog Colour"]))
    g.put(out.inputs["Shader"], shader)
    arrange(g.t)
    return g.t


def group_rim() -> bpy.types.NodeTree:
    """pow(1 - N.V, power) * colour * strength (spectral-arm.ts, body-shading.ts)."""
    g, a, out = new_group(
        "Rim Glow",
        [("Colour", "Color", (1, 0, 0)), ("Strength", "Float", 1.0), ("Power", "Float", 4.0), ("Normal", "Vector")],
        [("Emission", "Color")],
    )
    facing = g.max(g.dot(g.normalize(a["Normal"]), g.incoming()), 0.0)
    g.put(out.inputs[0], a["Colour"] * (g.pow(1.0 - facing, a["Power"]) * a["Strength"]))
    arrange(g.t)
    return g.t


def group_eye() -> bpy.types.NodeTree:
    """Bodhi's flaming eye (eye-material.ts). Coordinates run -1 to 1 across the disc."""
    e = DATA["eyeDefaults"]
    ng, na, nout = new_group("Eye Value Noise", [("P", "Vector")], [("Value", "Float")])
    i, f = ng.vmath("FLOOR", na["P"]), ng.vmath("FRACTION", na["P"])
    u = f * f * (ng.vec(3, 3, 3) - f * 2.0)

    def h(x: int, y: int) -> F:
        return ng.fract(ng.sin(ng.dot(i + (x, y, 0), (127.1, 311.7, 0))) * 43758.5453)

    ng.put(nout.inputs[0], ng.mix(ng.mix(h(0, 0), h(1, 0), u.x), ng.mix(h(0, 1), h(1, 1), u.x), u.y))
    arrange(ng.t)

    g, a, out = new_group(
        "Bodhi Eye",
        [
            ("Eye UV", "Vector"),
            ("Look", "Vector", (0, 0, 0)),
            ("Core", "Color", linear(e["core"])),
            ("Iris", "Color", linear(e["iris"])),
            ("Rim", "Color", linear(e["rim"])),
            ("Pulse", "Float", e["pulse"]),
            ("Open", "Float", 1.0),
            ("Flash", "Float", 0.0),
            ("Time", "Float", 0.0),
        ],
        [("Colour", "Color"), ("Alpha", "Float")],
    )

    def noise(x, y) -> F:
        return F(g, g.call(ng.t, P=g.vec(x, y)).outputs[0])

    p, t = a["Eye UV"], a["Time"]
    alpha = 1.0 - g.greater(g.pow(g.abs(p.x), 2.2) + g.pow(g.abs(p.y), 2.2), 1.0)
    r = g.length(g.vec(p.x, p.y))
    ring = g.normalize(g.vec(p.x, p.y))
    fx, fy = ring.x * 2.2 + r * 2.5, ring.y * 2.2 - t * 0.5
    flame, amp = None, 0.5
    for _ in range(4):
        part = noise(fx, fy) * amp
        flame = part if flame is None else flame + part
        fx, fy, amp = fx * 2.03 + 1.7, fy * 2.03 + 9.2, amp * 0.5
    streak = noise(ring.x * 9.0 + r * 4.0, ring.y * 9.0 - t * 0.9)
    heat = g.clamp01(flame * 0.9 + streak * 0.35 - r * 0.3)
    col = g.mix(a["Rim"], a["Iris"], g.smoothstep(0.2, 0.55, heat))
    col = g.mix(col, a["Core"], g.smoothstep(0.6, 0.9, heat))
    vein = 1.0 - g.abs(noise(ring.x * 5.0 + r * 3.0, ring.y * 5.0 - t * 1.5) * 2.0 - 1.0)
    col = col + a["Core"] * (g.pow(g.max(vein, 0.0), 14.0) * 0.8)

    # Slit pupil, slid by Look and squeezed the way it moved.
    look = g.vec(a["Look"].x, a["Look"].y)
    ll = g.length(look)
    ld = g.normalize(look)
    squeeze = g.sqrt(g.max(0.35, 1.0 - ll * ll / 0.64))
    pq = g.vec(p.x, p.y) - look
    al = g.dot(pq, ld)
    pq = pq + ld * (al / squeeze - al)
    width = 0.12 + 0.012 * a["Pulse"] * g.sin(t * 1.7)
    taper = g.max(0.0, 1.0 - g.pow(g.abs(pq.y) * 1.05, 1.8))
    half, ax = width * taper, g.abs(pq.x)
    pupil = g.smoothstep(half + 0.01, half - 0.005, ax)
    lip_w = half + 0.06 * taper
    lip = g.smoothstep(lip_w + 0.03, lip_w, ax) * g.greater(taper, 0.02)
    col = g.mix(col, a["Core"] * 1.2, lip * (1.0 - pupil) * 0.7)
    col = col * (1.0 - pupil)
    lid = 1.0 - g.smoothstep(a["Open"] - 0.05, a["Open"] + 0.05, g.abs(p.y))
    glow = 1.3 + a["Pulse"] * 0.35 * (0.5 + 0.5 * g.sin(t * 2.0))
    col = col * (lid * glow) + g.vec(1.0, 0.85, 0.6) * a["Flash"]
    g.put(out.inputs["Colour"], col)
    g.put(out.inputs["Alpha"], alpha * g.greater(lid, 0.0))
    arrange(g.t)
    return g.t


def group_surface(name: str, scan: dict, variety: dict, tiles: tuple[float, float]) -> bpy.types.NodeTree:
    """A scanned room surface with offset tiling, macro variation, moss, streaks and grime
    (surface-variety.ts). `tiles` is how often the scan repeats across the mesh's UVs."""
    room, moss_cfg = CFG["ROOM"], CFG["MOSS_LAYER"]
    floor = variety["moss"] == "floor"
    g, a, out = new_group(
        name,
        [
            ("Tint", "Color", linear(scan["tint"])),
            ("Normal Scale", "Float", scan["normalScale"]),
            ("Macro Strength", "Float", variety["macroStrength"]),
            ("Moss", "Float", 1.0),
            ("Moss Reach", "Float", variety["mossReach"]),
            ("Moss Tint", "Color", linear(moss_cfg["tint"])),
            ("Streaks", "Float", variety["streaks"]),
            ("Grime", "Float", variety["grime"]),
        ],
        [("Colour", "Color"), ("Roughness", "Float"), ("Normal", "Vector"), ("Moss Mask", "Float")],
    )

    def maps(cfg: dict) -> dict:
        d = cfg["dir"].strip("/")
        return {k: load_image(f"{d}/{v}", k != "basecolor") for k, v in cfg["maps"].items()}

    noise_img = load_image("textures/variety_noise.png", True)

    def var_noise(x, y) -> V:
        # RGB only: the game's fourth channel (moss patches) is replaced by an offset blue read.
        return g.image(noise_img, g.vec(x / 8.0, y / 8.0), "Variety noise")

    uv = g.uv()
    suv = g.vec(uv.x * tiles[0], uv.y * tiles[1])
    pos = g.game_pos()
    along = pos.x + pos.z
    px, py = (pos.x, pos.z) if floor else (along, pos.y)

    # Offset tiling: two regions, each reading the scan from its own offset.
    cells = variety["tileCells"]
    level = var_noise(suv.x * cells + 0.2, suv.y * cells + 0.2).y * 8.0
    index = g.floor(level)

    def offset(k: F) -> V:
        def hash2(y: float) -> F:
            qx, qy = g.fract(k * 123.34), g.fract(g.math("ADD", y * 456.21, 0.0))
            d = qx * (qx + 45.32) + qy * (qy + 45.32)
            return g.fract((qx + d) * (qy + d))

        parts = []
        for axis, seed in ((0, 1.7), (1, 9.3)):
            o, snap = hash2(seed), variety["tileSnap"][axis]
            if snap:
                o = g.floor(o * snap) / snap
            parts.append(o * variety["tileAxis"][axis])
        return g.vec(*parts)

    off_a, off_b = offset(index), offset(index + 1.0)
    blend = variety["tileBlend"]
    w = g.smoothstep(0.5 - blend, 0.5 + blend, g.fract(level))

    def sample(img, at: V, label: str) -> V:
        return g.mix(g.image(img, at + off_a, label + " A"), g.image(img, at + off_b, label + " B"), w)

    scan_maps, moss_maps = maps(scan), maps(moss_cfg)
    muv = suv * (scan["tileMetres"] / moss_cfg["tileMetres"])

    ms = variety["macroScale"]
    mx, my = px / ms, py / ms
    macro = 0.7 * var_noise(mx, my).x + 0.3 * var_noise(mx * 0.37 + 0.31, my * 0.37 + 0.77).x
    hue_t = var_noise(mx * 0.59 + 0.61, my * 0.59 + 0.61).y
    rag = var_noise(px * 0.9 + 0.13, py * 0.9 + 0.13).z

    reach = a["Moss Reach"]
    if floor:
        edge = g.min(room["halfWidth"] - g.abs(pos.x), room["depth"] - g.abs(pos.z))
        base = 1.0 - g.smoothstep(reach * 0.3, reach, edge + (rag - 0.5) * 1.2)
        grime = 1.0 - g.smoothstep(0.0, 0.8, edge + (rag - 0.5) * 0.5)
        stain = 1.0 - a["Grime"] * 0.35 * grime
    else:
        h, top = pos.y, room["wallHeight"]
        base = 1.0 - g.smoothstep(reach * 0.35, reach, h + (rag - 0.5) * 1.6)
        patch = var_noise(px * 0.32 + 3.77, py * 0.32 + 5.77).z
        base = g.clamp01(base + g.smoothstep(0.64, 0.78, patch) * variety["mossPatches"])
        streak = g.smoothstep(0.55, 0.8, var_noise(along * 1.7 + 0.5, h * 0.11 + 0.5).x)
        streak = streak * g.smoothstep(top * 0.2, top * 0.85, h + (rag - 0.5) * 3.0)
        grime = 1.0 - g.smoothstep(0.0, 1.1, h + (rag - 0.5) * 0.6)
        stain = 1.0 - a["Streaks"] * 0.45 * streak - a["Grime"] * 0.4 * grime
    base = base * a["Moss"]

    strength = a["Macro Strength"]
    colour = sample(scan_maps["basecolor"], suv, "Scan colour")
    m = g.mix(1.0, 0.6 + 0.8 * macro, strength)
    hue = g.mix(g.vec(0.93, 0.98, 1.06), g.vec(1.06, 1.0, 0.9), hue_t)
    lit = colour * a["Tint"] * g.mix(g.vec(1, 1, 1), hue, strength) * (m * stain)
    recess = 1.0 - g.smoothstep(0.08, 0.4, g.dot(colour, (0.299, 0.587, 0.114)))
    moss = g.smoothstep(0.15, 0.85, base * (0.6 + 0.9 * recess)) * g.greater(base, 0.001)
    moss_col = sample(moss_maps["basecolor"], muv, "Moss colour") * a["Moss Tint"] * (m * stain)
    g.put(out.inputs["Colour"], g.mix(lit, moss_col, moss))

    rough = sample(scan_maps["roughness"], suv, "Scan roughness").y
    rough = rough * g.mix(1.0, 0.85 + 0.3 * hue_t, strength)
    g.put(out.inputs["Roughness"], g.mix(rough, sample(moss_maps["roughness"], muv, "Moss roughness").y, moss))

    n = g.mix(sample(scan_maps["normal"], suv, "Scan normal"), sample(moss_maps["normal"], muv, "Moss normal"), moss)
    g.put(out.inputs["Normal"], scaled_normal(g, n, a["Normal Scale"]))
    g.put(out.inputs["Moss Mask"], moss)
    arrange(g.t)
    return g.t


# --- materials ------------------------------------------------------------------------------


def scaled_normal(g: Graph, texel: V, scale) -> V:
    """three.js normalScale: multiplies the map's XY before normalising."""
    n = texel * 2.0 - (1, 1, 1)
    n = g.normalize(g.vec(n.x * scale, n.y * scale, n.z))
    node = g.node("ShaderNodeNormalMap")
    g.put(node.inputs["Color"], n * 0.5 + (0.5, 0.5, 0.5))
    return V(g, node.outputs[0])


def new_material(name: str) -> tuple[bpy.types.Material, Graph]:
    mat = bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    mat.node_tree.nodes.clear()
    mat.use_fake_user = True
    return mat, Graph(mat.node_tree)


def principled(g: Graph, **inputs):
    n = g.node("ShaderNodeBsdfPrincipled")
    for k, v in inputs.items():
        g.put(n.inputs[k.replace("_", " ")], v)
    return n.outputs[0]


def clock(g: Graph) -> F:
    """Seconds, from the current frame."""
    n = g.node("ShaderNodeValue", "Time (seconds)")
    n.outputs[0].driver_add("default_value").driver.expression = f"frame / {FPS}"
    return F(g, n.outputs[0])


def finish(g: Graph, shader, atmosphere, scene_fog: bool = True, alpha=None) -> None:
    n = g.call(atmosphere, Shader=shader, Time=clock(g))
    if not scene_fog:
        n.inputs["Scene Fog"].default_value = 0.0
    result = n.outputs[0]
    if alpha is not None:
        result = g.mix_shader(alpha, g.node("ShaderNodeBsdfTransparent").outputs[0], result)
    g.put(g.node("ShaderNodeOutputMaterial").inputs["Surface"], result)
    arrange(g.t)


def source_maps(mat: bpy.types.Material) -> tuple:
    """(colour, normal, roughness factor) of an imported glTF material."""
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")

    def upstream(sock):
        todo = [sock]
        while todo:
            for link in todo.pop().links:
                if link.from_node.type == "TEX_IMAGE":
                    return link.from_node.image
                todo += list(link.from_node.inputs)
        return None

    return upstream(bsdf.inputs["Base Color"]), upstream(bsdf.inputs["Normal"]), bsdf.inputs["Roughness"].default_value


def arm_material(name: str, src, nexus: float, rim, atmosphere) -> bpy.types.Material:
    sp = DATA["spectral"]
    colour, normal, rough = source_maps(src)
    mat, g = new_material(name)
    n = scaled_normal(g, g.image(normal, None, "Normal"), 1.0)
    glow = g.call(rim, Colour=linear(sp["colour"]), Strength=sp["rimStrength"], Power=sp["rimPower"], Normal=n)
    s = principled(
        g, Base_Color=g.image(colour, None, "Colour") * linear(sp["baseTint"]), Roughness=rough,
        Normal=n, Emission_Color=V(g, glow.outputs[0]), Emission_Strength=1.0,
    )
    # Nexus clip: only the arm that has come out of Bodhi's back is drawn.
    arm_s = g.node("ShaderNodeAttribute", "Distance along arm", attribute_name="_ARM_S")
    limit = g.node("ShaderNodeValue", "Nexus limit")
    limit.outputs[0].default_value = nexus
    finish(g, s, atmosphere, alpha=g.less(F(g, arm_s.outputs["Fac"]), F(g, limit.outputs[0])))
    return mat


def body_material(src, hood: bpy.types.Object, rim, atmosphere) -> bpy.types.Material:
    b = DATA["body"]
    colour, normal, rough = source_maps(src)
    mat, g = new_material("MENU_Bodhi_Body")
    n = scaled_normal(g, g.image(normal, None, "Normal"), 1.0)
    col = g.image(colour, None, "Colour")
    grey = g.dot(col, (0.299, 0.587, 0.114))
    col = g.mix(g.vec(grey, grey, grey), col, b["uSaturation"])
    glow = g.call(rim, Colour=b["uRimColour"], Strength=b["uRimStrength"], Power=b["uRimPower"], Normal=n)
    s = principled(g, Base_Color=col, Roughness=rough, Normal=n, Emission_Color=V(g, glow.outputs[0]), Emission_Strength=1.0)
    # Hood void: black behind the face eye. The Hood_Void empty is its frame (X side, Y up, Z out).
    tc = g.node("ShaderNodeTexCoord", "Hood_Void frame", object=hood)
    hd = V(g, tc.outputs["Object"]) - (0, b["uHoodLift"], 0)
    across = g.length(g.vec(hd.x / b["uHoodWidth"], hd.y / b["uHoodHeight"]))
    void = (1.0 - g.smoothstep(1.0, 1.3, across)) * (1.0 - g.smoothstep(0.0, b["uHoodDepth"], hd.z))
    s = g.mix_shader(void, s, g.emission((0, 0, 0), 0.0))
    finish(g, s, atmosphere)
    return mat


def eye_material(name: str, look: list[float], group, atmosphere) -> bpy.types.Material:
    mat, g = new_material(name)
    e = g.call(group, Eye_UV=g.uv("EyeUV"), Look=(*look, 0.0), Time=clock(g))
    finish(g, g.emission(V(g, e.outputs["Colour"])), atmosphere, scene_fog=False, alpha=F(g, e.outputs["Alpha"]))
    return mat


def surface_material(name: str, group, atmosphere) -> bpy.types.Material:
    mat, g = new_material(name)
    n = g.call(group)
    s = principled(g, Base_Color=n.outputs["Colour"], Roughness=n.outputs["Roughness"], Normal=n.outputs["Normal"])
    finish(g, s, atmosphere)
    return mat


def accent_material(atmosphere) -> bpy.types.Material:
    scan = CFG["WALL_ACCENT"]["scan"]
    d = scan["dir"].strip("/")
    mat, g = new_material("MENU_Wall_Accent")
    img = {k: load_image(f"{d}/{v}", k != "basecolor") for k, v in scan["maps"].items()}
    s = principled(
        g, Base_Color=g.image(img["basecolor"], None, "Colour") * linear(scan["tint"]),
        Roughness=g.image(img["roughness"], None, "Roughness").y,
        Normal=scaled_normal(g, g.image(img["normal"], None, "Normal"), scan["normalScale"]),
    )
    finish(g, s, atmosphere)
    return mat


def plain_material(name: str, scan: dict, tiles: tuple[float, float]) -> bpy.types.Material:
    """A room scan on a Principled shader, nothing else."""
    d = scan["dir"].strip("/")
    mat, g = new_material(name)
    img = {k: load_image(f"{d}/{v}", k != "basecolor") for k, v in scan["maps"].items()}
    uv = g.uv()
    at = g.vec(uv.x * tiles[0], uv.y * tiles[1])
    normal = g.node("ShaderNodeNormalMap")
    g.put(normal.inputs["Color"], g.image(img["normal"], at, "Normal"))
    s = principled(
        g, Base_Color=g.image(img["basecolor"], at, "Colour"),
        Roughness=g.image(img["roughness"], at, "Roughness"), Normal=normal.outputs[0],
    )
    g.put(g.node("ShaderNodeOutputMaterial").inputs["Surface"], s)
    arrange(g.t)
    return mat


def cut_hidden_arm(obj: bpy.types.Object, limit: float) -> None:
    """Deletes the spare arm length the game's shader hides inside Bodhi's back."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    layer = bm.verts.layers.float["_ARM_S"]
    faces = [f for f in bm.faces if all(v[layer] >= limit for v in f.verts)]
    bmesh.ops.delete(bm, geom=faces, context="FACES")
    bm.to_mesh(obj.data)
    bm.free()


# --- scene ----------------------------------------------------------------------------------


def collection(name: str) -> bpy.types.Collection:
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    return c


def link(obj: bpy.types.Object, col: bpy.types.Collection) -> bpy.types.Object:
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)
    return obj


def import_glb(name: str, col: bpy.types.Collection) -> list[bpy.types.Object]:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(ROOT / "models" / f"{name}.glb"))
    new = [o for o in bpy.data.objects if o not in before]
    # The importer makes a helper shape for bones; it stays out of the scene's collections.
    out = []
    for o in new:
        if any(c.name.startswith("glTF_not_exported") for c in o.users_collection):
            continue
        out.append(link(o, col))
    return out


def parent_roots(objs: list[bpy.types.Object], parent: bpy.types.Object) -> None:
    for o in objs:
        if o.parent is None:
            o.parent = parent


def empty(name: str, world: Matrix, col: bpy.types.Collection, size: float = 1.0) -> bpy.types.Object:
    o = bpy.data.objects.new(name, None)
    o.empty_display_size = size
    col.objects.link(o)
    o.matrix_world = world
    return o


def plane(name: str, w: float, h: float, mat, col, loc, rot=(0, 0, 0)) -> bpy.types.Object:
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name="UVMap")
    for i, c in enumerate(((0, 0), (1, 0), (1, 1), (0, 1))):
        uv.data[i].uv = c
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    o.location, o.rotation_euler = loc, rot
    col.objects.link(o)
    return o


def sun(name: str, cfg: dict, position: Vector, target: Vector, shadow: bool, col) -> None:
    light = bpy.data.lights.new(name, "SUN")
    light.color, light.energy = linear(cfg["colour"]), cfg["intensity"]
    light.angle, light.use_shadow = 0.0, shadow
    o = bpy.data.objects.new(name, light)
    o.location = position
    o.rotation_euler = (target - position).to_track_quat("-Z", "Y").to_euler()
    col.objects.link(o)


def bake_node_transform(obj: bpy.types.Object, glb: str) -> None:
    """Applies a skinned mesh's own node transform to its vertices. glTF says to ignore it, and
    Blender does, but the game binds Bodhi's body with it (bodhi-body.ts), so it is needed here."""
    raw = (ROOT / "models" / f"{glb}.glb").read_bytes()
    doc = json.loads(raw[20 : 20 + int.from_bytes(raw[12:16], "little")])
    node = next(n for n in doc["nodes"] if n.get("name") == obj.name)
    x, y, z, w = node.get("rotation", (0, 0, 0, 1))
    m = Matrix.LocRotScale(
        Vector(node.get("translation", (0, 0, 0))),
        Quaternion((w, x, y, z)),
        Vector(node.get("scale", (1, 1, 1))),
    )
    obj.data.transform(C @ m @ C.inverted())


def set_idle(arm: bpy.types.Object) -> None:
    """Plays idle_passive; the other idle clips stay in the file, the attacks only in the GLB."""
    ad = arm.animation_data
    if ad is None:
        return
    keep = {}
    for track in list(ad.nla_tracks):
        for strip in track.strips:
            keep[track.name] = (strip.action, strip.action_slot)
        ad.nla_tracks.remove(track)
    ad.action = None
    for clip, (action, slot) in keep.items():
        if clip.startswith("idle_"):
            action.name = f"{arm.name}_{clip}"
            action.use_fake_user = True
            if clip == "idle_passive":
                ad.action, ad.action_slot = action, slot
        else:
            bpy.data.actions.remove(action)
    if ad.action is None:  # the body has no idle: back to its rest pose
        for bone in arm.pose.bones:
            bone.matrix_basis = Matrix.Identity(4)


def compositor(scene: bpy.types.Scene) -> None:
    """Bloom and vignette (post.ts). Exposure is on the scene's view settings."""
    p = CFG["POST"]
    t = bpy.data.node_groups.new("Menu Post", "CompositorNodeTree")
    t.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    scene.compositing_node_group = t
    rl, out = t.nodes.new("CompositorNodeRLayers"), t.nodes.new("NodeGroupOutput")
    glare = t.nodes.new("CompositorNodeGlare")
    glare.label = "Bloom"
    glare.inputs["Type"].default_value = "Bloom"
    glare.inputs["Quality"].default_value = "High"
    glare.inputs["Threshold"].default_value = p["bloomThreshold"]
    glare.inputs["Smoothness"].default_value = p["bloomSmoothing"]
    glare.inputs["Strength"].default_value = BLOOM_STRENGTH
    glare.inputs["Size"].default_value = BLOOM_SIZE
    g = Graph(t)
    co = g.node("CompositorNodeImageCoordinates")
    t.links.new(rl.outputs["Image"], co.inputs[0])
    uv = V(g, co.outputs["Normalized"])
    d = g.vmath("DISTANCE", uv, (0.5, 0.5, 0.0))
    vig = g.smoothstep(0.8, p["vignetteOffset"] * 0.799, d * (p["vignetteDarkness"] + p["vignetteOffset"]))
    mul = g.node("ShaderNodeMix", "Vignette", data_type="RGBA", blend_type="MULTIPLY")
    mul.inputs[0].default_value = 1.0
    t.links.new(rl.outputs["Image"], glare.inputs["Image"])
    t.links.new(glare.outputs["Image"], mul.inputs[6])
    t.links.new(vig.s, mul.inputs[7])
    t.links.new(mul.outputs[2], out.inputs[0])
    arrange(t)


BLOOM_STRENGTH = 0.35
BLOOM_SIZE = 0.35
# Stops of viewing exposure in the clean file: the game's lights are dim without its effects.
CLEAN_EXPOSURE = 2.0


def build(clean: bool) -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = "Bodhi_Menu"
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 1, LOOP_FRAMES
    room, bodhi, lights = collection("ROOM"), collection("BODHI"), collection("LIGHTS_CAMERA")

    if not clean:
        atmosphere, rim, eye = group_atmosphere(group_noise3()), group_rim(), group_eye()

    # Room: only what the menu camera sees.
    r = CFG["ROOM"]
    w, d, h = r["halfWidth"] * 2, r["depth"] * 2, r["wallHeight"]
    ft, wt = CFG["FLOOR_TEXTURE"]["tileMetres"], CFG["WALL_TEXTURE"]["tileMetres"]
    floor_tiles, wall_tiles = (w / ft, d / ft), (w / wt, h / wt)
    if clean:
        floor_mat = plain_material("Floor", CFG["FLOOR_TEXTURE"], floor_tiles)
        wall_mat = plain_material("Wall", CFG["WALL_TEXTURE"], wall_tiles)
        accent = plain_material("Wall_Accent", CFG["WALL_ACCENT"]["scan"], (1, 1))
    else:
        floor = group_surface("Floor Surface", CFG["FLOOR_TEXTURE"], CFG["FLOOR_VARIETY"], floor_tiles)
        wall = group_surface("Wall Surface", CFG["WALL_TEXTURE"], CFG["WALL_VARIETY"], wall_tiles)
        floor_mat = surface_material("MENU_Floor", floor, atmosphere)
        wall_mat = surface_material("MENU_Wall", wall, atmosphere)
        accent = accent_material(atmosphere)
    up = math.pi / 2
    plane("floor", w, d, floor_mat, room, (0, 0, r["floorY"]))
    plane("wall_back", w, h, wall_mat, room, (0, r["depth"], r["floorY"] + h / 2), (up, 0, 0))
    for i, (x, y, z) in enumerate(DATA["accents"]):
        s = CFG["WALL_ACCENT"]["size"]
        plane(f"wall_accent_{i}", s, s, accent, room, (x, -z, y), (up, 0, 0))

    # Backdrop: its own glTF material, without scene fog as in the game.
    objs = import_glb("metal_backdrop", room)
    parent_roots(objs, empty("Backdrop", matrix(DATA["nodes"]["backdrop"]), room))
    for o in objs:
        if o.type != "MESH":
            continue
        o.name = "metal_backdrop"
        mat = o.data.materials[0]
        mat.name = "Backdrop" if clean else "MENU_Backdrop"
        if clean:
            continue
        g = Graph(mat.node_tree)
        out = next(n for n in mat.node_tree.nodes if n.type == "OUTPUT_MATERIAL")
        a = g.call(atmosphere, Shader=out.inputs["Surface"].links[0].from_socket, Time=clock(g))
        a.inputs["Scene Fog"].default_value = 0.0
        a.location = (out.location.x, out.location.y + 300)
        out.location.x += 320
        g.put(out.inputs["Surface"], a.outputs[0])

    # Bodhi: body and five arms share one root, in the game's figure units.
    root = empty("Bodhi", matrix(DATA["nodes"]["bodhi"]), bodhi)
    for name in ["bodhi_body_rig", *(f"bodhi_arm_{k}_rig" for k in range(5))]:
        objs = import_glb(name, bodhi)
        parent_roots(objs, root)
        rig = next(o for o in objs if o.type == "ARMATURE")
        rig.name = rig.data.name = name
        rig.show_in_front = False
        set_idle(rig)
        scene.frame_set(1)
        for o in objs:
            if o.type != "MESH":
                continue
            if o.name.startswith("eye_"):
                e = DATA["eyes"][o.name]
                if o.name.startswith("eye_face"):
                    o.matrix_world = matrix(e["matrixWorld"])
                layer = o.data.uv_layers.new(name="EyeUV")
                for loop in o.data.loops:
                    layer.data[loop.index].uv = e["eyeUv"][loop.vertex_index * 2 : loop.vertex_index * 2 + 2]
                if clean:
                    o.data.materials[0].name = o.name
                    continue
                o.data.materials[0] = eye_material(f"MENU_{o.name}", e["look"], eye, atmosphere)
            elif name == "bodhi_body_rig":
                bake_node_transform(o, name)
                if clean:
                    o.data.materials[0].name = "Bodhi_Body"
                    continue
                b, s = DATA["body"], DATA["body"]["uHoodScale"]
                cols = [Vector(b[k]) * s for k in ("uHoodSide", "uHoodUp", "uHoodAxis")]
                m = Matrix.Identity(4)
                for c, v in enumerate(cols):
                    v = C.to_3x3() @ v
                    for row in range(3):
                        m[row][c] = v[row]
                m.translation = C.to_3x3() @ Vector(b["uHoodCentre"])
                hood = empty("Hood_Void", m, bodhi, 0.1)
                hood.parent, hood.parent_type, hood.parent_bone = rig, "BONE", "head"
                bpy.context.view_layer.update()
                hood.matrix_world = m
                o.data.materials[0] = body_material(o.data.materials[0], hood, rim, atmosphere)
            else:
                k = int(name.split("_")[2])
                if clean:
                    cut_hidden_arm(o, DATA["nexus"][k])
                for i, part in enumerate(("Surface", "Extension")):
                    if clean:
                        o.data.materials[i].name = f"Arm{k}_{part}"
                        continue
                    o.data.materials[i] = arm_material(
                        f"MENU_Arm{k}_{part}", o.data.materials[i], DATA["nexus"][k], rim, atmosphere)

    # Lights. three.js light units match Blender's: irradiance, and radiance = ambient / pi.
    lc, bc = CFG["LIGHTS"], CFG["BODHI"]
    centre = Vector((bc["position"]["x"], -bc["position"]["z"], r["floorY"] + bc["topArmHeight"] / 2))
    kx, ky, kz = lc["key"]["position"]
    sun("Key", lc["key"], centre + Vector((kx, -kz, ky)), centre, True, lights)
    rx, ry, rz = lc["rim"]["position"]
    sun("Rim", lc["rim"], Vector((rx, -rz, ry)), Vector((0, 0, 0)), False, lights)
    world = bpy.data.worlds.new("Menu_World")
    scene.world = world
    if world.node_tree is None:
        world.use_nodes = True
    world.node_tree.nodes.clear()
    g = Graph(world.node_tree)
    amb = [c * lc["ambient"]["intensity"] / math.pi for c in linear(lc["ambient"]["colour"])]
    bg = g.node("ShaderNodeBackground")
    ray = g.node("ShaderNodeLightPath")
    g.put(bg.inputs[0], g.mix(g.vec(*amb), g.vec(*linear(CFG["FOG"]["colour"])), F(g, ray.outputs["Is Camera Ray"])))
    g.put(g.node("ShaderNodeOutputWorld").inputs[0], bg.outputs[0])
    arrange(world.node_tree)

    # Camera.
    c = DATA["camera"]
    cam = bpy.data.cameras.new("Menu_Camera")
    cam.sensor_fit, cam.angle = "VERTICAL", math.radians(c["fov"])
    cam.clip_start, cam.clip_end = 0.1, 100
    co = bpy.data.objects.new("Menu_Camera", cam)
    x, y, z, qw = c["quaternion"]
    co.matrix_world = C @ Matrix.LocRotScale(Vector(c["position"]), Quaternion((qw, x, y, z)), None)
    lights.objects.link(co)
    scene.camera = co

    # Render settings: the game has no tone mapping, only an exposure multiply; direct light only.
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = CLEAN_EXPOSURE if clean else math.log2(CFG["POST"]["exposure"])
    scene.render.engine = "BLENDER_EEVEE"
    scene.cycles.max_bounces = 0
    scene.cycles.transparent_max_bounces = 16
    scene.cycles.samples = 64
    if not clean:
        compositor(scene)
        # Drop the imported materials the ported ones replaced.
        for m in list(bpy.data.materials):
            if not m.name.startswith("MENU_"):
                bpy.data.materials.remove(m)
    scene.frame_set(1)
    # Model textures are packed by the importer; room textures stay as files in textures/.
    blend = str(ROOT / f"menu_scene_{'clean' if clean else 'game_look'}.blend")
    bpy.ops.wm.save_as_mainfile(filepath=blend, compress=True)
    bpy.ops.file.make_paths_relative()
    bpy.ops.wm.save_as_mainfile(filepath=blend, compress=True)
    print("saved", blend)


if __name__ == "__main__":
    build(clean=False)
    build(clean=True)
