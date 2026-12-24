"""Node-building helpers: write GLSL-like expressions, get Blender shader nodes.

`Graph` wraps a node tree. Values are `F` (float) or `V` (vector / colour); the operators and
functions below add Math and Vector Math nodes. Game space is three.js (Y up); `game_pos` turns
Blender's world position (Z up) into it, so formulas can be copied from the game unchanged.
"""

from __future__ import annotations

import bpy


class F:
    def __init__(self, g: "Graph", s) -> None:
        self.g, self.s = g, s

    def _b(self, op: str, o, swap: bool = False) -> "F":
        return self.g.math(op, o, self) if swap else self.g.math(op, self, o)

    def __add__(self, o): return self._b("ADD", o)
    def __radd__(self, o): return self._b("ADD", o, True)
    def __sub__(self, o): return self._b("SUBTRACT", o)
    def __rsub__(self, o): return self._b("SUBTRACT", o, True)
    def __mul__(self, o): return o * self if isinstance(o, V) else self._b("MULTIPLY", o)
    def __rmul__(self, o): return self._b("MULTIPLY", o, True)
    def __truediv__(self, o): return self._b("DIVIDE", o)
    def __rtruediv__(self, o): return self._b("DIVIDE", o, True)


class V:
    def __init__(self, g: "Graph", s) -> None:
        self.g, self.s = g, s
        self._sep = None

    def _c(self, i: int) -> F:
        if self._sep is None:
            n = self.g.node("ShaderNodeSeparateXYZ")
            self.g.put(n.inputs[0], self)
            self._sep = n
        return F(self.g, self._sep.outputs[i])

    x = property(lambda self: self._c(0))
    y = property(lambda self: self._c(1))
    z = property(lambda self: self._c(2))

    def __add__(self, o): return self.g.vmath("ADD", self, o)
    def __sub__(self, o): return self.g.vmath("SUBTRACT", self, o)

    def __mul__(self, o):
        if isinstance(o, (F, int, float)):
            return self.g.vmath("SCALE", self, scale=o)
        return self.g.vmath("MULTIPLY", self, o)


class Graph:
    def __init__(self, tree: bpy.types.NodeTree) -> None:
        self.t = tree
        self._geo = None

    # --- plumbing ---------------------------------------------------------------------------
    def node(self, kind: str, label: str = "", **props) -> bpy.types.Node:
        n = self.t.nodes.new(kind)
        if label:
            n.label = n.name = label
        for k, v in props.items():
            setattr(n, k, v)
        return n

    def put(self, socket, value) -> None:
        if isinstance(value, (F, V)):
            self.t.links.new(value.s, socket)
        elif isinstance(value, bpy.types.NodeSocket):
            self.t.links.new(value, socket)
        elif isinstance(value, (int, float)) and hasattr(socket.default_value, "__len__"):
            socket.default_value = [value] * len(socket.default_value)
        elif isinstance(value, (tuple, list)):
            size = len(socket.default_value)
            socket.default_value = (tuple(value) + (1.0,) * size)[:size]
        else:
            socket.default_value = value

    def math(self, op: str, *args) -> F:
        n = self.node("ShaderNodeMath", operation=op)
        for i, a in enumerate(args):
            self.put(n.inputs[i], a)
        return F(self, n.outputs[0])

    def vmath(self, op: str, a, b=None, scale=None):
        n = self.node("ShaderNodeVectorMath", operation=op)
        self.put(n.inputs[0], a)
        if b is not None:
            self.put(n.inputs[1], b)
        if scale is not None:
            self.put(n.inputs["Scale"], scale)
        if op in ("DOT_PRODUCT", "LENGTH", "DISTANCE"):
            return F(self, n.outputs["Value"])
        return V(self, n.outputs["Vector"])

    # --- GLSL functions ---------------------------------------------------------------------
    def vec(self, x=0.0, y=0.0, z=0.0) -> V:
        n = self.node("ShaderNodeCombineXYZ")
        for i, a in enumerate((x, y, z)):
            self.put(n.inputs[i], a)
        return V(self, n.outputs[0])

    def floor(self, a): return self.math("FLOOR", a)
    def fract(self, a): return self.math("FRACT", a)
    def sin(self, a): return self.math("SINE", a)
    def abs(self, a): return self.math("ABSOLUTE", a)
    def exp(self, a): return self.math("EXPONENT", a)
    def pow(self, a, b): return self.math("POWER", a, b)
    def sqrt(self, a): return self.math("SQRT", a)
    def min(self, a, b): return self.math("MINIMUM", a, b)
    def max(self, a, b): return self.math("MAXIMUM", a, b)
    def less(self, a, b): return self.math("LESS_THAN", a, b)
    def greater(self, a, b): return self.math("GREATER_THAN", a, b)
    def dot(self, a, b): return self.vmath("DOT_PRODUCT", a, b)
    def length(self, a): return self.vmath("LENGTH", a)
    def normalize(self, a): return self.vmath("NORMALIZE", a)

    def clamp01(self, a) -> F:
        f = self.math("ADD", a, 0.0)
        f.s.node.use_clamp = True
        return f

    def smoothstep(self, lo, hi, x) -> F:
        """GLSL smoothstep; `lo` may be above `hi`, which flips it."""
        span = hi - lo
        t = self.clamp01((self.math("SUBTRACT", x, lo)) / span)
        return t * t * (3.0 - 2.0 * t)

    def mix(self, a, b, t):
        if isinstance(a, V) or isinstance(b, V):
            n = self.node("ShaderNodeMix", data_type="VECTOR", clamp_factor=False)
            self.put(n.inputs[0], t)
            self.put(n.inputs[4], a)
            self.put(n.inputs[5], b)
            return V(self, n.outputs[1])
        n = self.node("ShaderNodeMix", data_type="FLOAT", clamp_factor=False)
        self.put(n.inputs[0], t)
        self.put(n.inputs[2], a)
        self.put(n.inputs[3], b)
        return F(self, n.outputs[0])

    # --- scene inputs -----------------------------------------------------------------------
    @property
    def geo(self):
        if self._geo is None:
            self._geo = self.node("ShaderNodeNewGeometry")
        return self._geo

    def to_game(self, v: V) -> V:
        """Blender world (Z up) to game world (Y up)."""
        return self.vec(v.x, v.z, -1.0 * v.y)

    def game_pos(self) -> V: return self.to_game(V(self, self.geo.outputs["Position"]))
    def game_view(self) -> V: return self.to_game(V(self, self.geo.outputs["Incoming"]))
    def incoming(self) -> V: return V(self, self.geo.outputs["Incoming"])

    def uv(self, name: str = "") -> V:
        return V(self, self.node("ShaderNodeUVMap", uv_map=name).outputs[0])

    def image(self, image, uv, label: str = "") -> V:
        n = self.node("ShaderNodeTexImage", label, image=image)
        if uv is not None:
            self.put(n.inputs[0], uv)
        return V(self, n.outputs["Color"])

    def call(self, group: bpy.types.NodeTree, label: str = "", **inputs) -> bpy.types.Node:
        n = self.node("ShaderNodeGroup", label or group.name)
        n.node_tree = group
        n.width = 240
        for k, v in inputs.items():
            self.put(n.inputs[k.replace("_", " ")], v)
        return n

    # --- shaders ----------------------------------------------------------------------------
    def emission(self, colour, strength=1.0):
        n = self.node("ShaderNodeEmission")
        self.put(n.inputs[0], colour)
        self.put(n.inputs[1], strength)
        return n.outputs[0]

    def mix_shader(self, t, a, b):
        n = self.node("ShaderNodeMixShader")
        self.put(n.inputs[0], t)
        self.t.links.new(a, n.inputs[1])
        self.t.links.new(b, n.inputs[2])
        return n.outputs[0]


def new_group(name: str, inputs: list[tuple], outputs: list[tuple]):
    """A shader node group. `inputs`: (name, 'Float'|'Vector'|'Color'|'Shader', default)."""
    tree = bpy.data.node_groups.new(name, "ShaderNodeTree")
    for label, kind, *default in inputs:
        s = tree.interface.new_socket(label, in_out="INPUT", socket_type=f"NodeSocket{kind}")
        if default:
            d = default[0]
            s.default_value = tuple(d) + (1.0,) if kind == "Color" else d
    for label, kind in outputs:
        tree.interface.new_socket(label, in_out="OUTPUT", socket_type=f"NodeSocket{kind}")
    g = Graph(tree)
    gi, go = g.node("NodeGroupInput"), g.node("NodeGroupOutput")
    args = {}
    for label, kind, *_ in inputs:
        s = gi.outputs[label]
        args[label] = F(g, s) if kind == "Float" else V(g, s) if kind != "Shader" else s
    return g, args, go


def arrange(tree: bpy.types.NodeTree) -> None:
    """Lays nodes out left to right by how far they are from the output."""
    depth: dict[str, int] = {n.name: 0 for n in tree.nodes}
    links = [(l.from_node.name, l.to_node.name) for l in tree.links]
    for _ in range(len(tree.nodes)):
        changed = False
        for a, b in links:
            if depth[a] < depth[b] + 1:
                depth[a] = depth[b] + 1
                changed = True
        if not changed:
            break
    column: dict[int, float] = {}
    for n in tree.nodes:
        d = depth[n.name]
        y = column.get(d, 0.0)
        n.location = (-280 * d, y)
        column[d] = y - (330 if n.type in {"TEX_IMAGE", "BSDF_PRINCIPLED", "GROUP"} else 190)
