"""Puts the game's flaming eye (eye-material.ts) on Bodhi's six eyes, in place of the plain glowing discs."""

from __future__ import annotations

import bpy

from build_menu_scene import DATA, clock, group_eye
from shader_nodes import F, Graph, V, arrange


def add_eye_art(gain: float, aovs: dict[str, float] | None = None, limit: float | None = None) -> None:
    """`gain` scales the eye's brightness to suit the file's viewing exposure; `limit` caps it."""
    group = group_eye()
    for obj in bpy.context.scene.objects:
        if not obj.name.startswith("eye_"):
            continue
        mat = obj.data.materials[0]
        mat.node_tree.nodes.clear()
        g = Graph(mat.node_tree)
        eye = g.call(group, Eye_UV=g.uv("EyeUV"), Look=(*DATA["eyes"][obj.name]["look"], 0.0), Time=clock(g))
        colour = V(g, eye.outputs["Colour"]) * gain
        if limit is not None:
            colour = g.vmath("MINIMUM", colour, g.vec(limit, limit, limit))
        clear = g.node("ShaderNodeBsdfTransparent").outputs[0]
        shader = g.mix_shader(F(g, eye.outputs["Alpha"]), clear, g.emission(colour))
        g.put(g.node("ShaderNodeOutputMaterial").inputs["Surface"], shader)
        for name, value in (aovs or {}).items():
            g.node("ShaderNodeOutputAOV", name, aov_name=name).inputs["Value"].default_value = value
        arrange(g.t)
