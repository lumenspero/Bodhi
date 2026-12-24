"""Read the string anchors and bow transform from the bow blend, without saving it.

Run from the repo root (Blender, headless):
    blender -b -P tools/blender/read_bow_anchors.py -- assets/work/branch_bow/bodhi_body_lp.blend assets/work/bow_anchor_stats.json

Lists every empty and every object with 'anchor' or 'string' in its name, with world and
local locations. Also writes the bow object's transform (bodhi_body_lo).
"""
import json
import sys
from pathlib import Path

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
blend = Path(argv[0]) if argv else Path('assets/work/branch_bow/bodhi_body_lp.blend')
out = Path(argv[1]) if len(argv) > 1 else Path('assets/work/bow_anchor_stats.json')

bpy.ops.wm.open_mainfile(filepath=str(blend.resolve()))

anchors = {}
for o in bpy.data.objects:
    name = o.name.lower()
    if o.type == 'EMPTY' or 'anchor' in name or 'string' in name:
        anchors[o.name] = {
            'type': o.type,
            'world': [round(c, 5) for c in o.matrix_world.translation],
            'local': [round(c, 5) for c in o.location],
            'parent': o.parent.name if o.parent else None,
        }

bow = bpy.data.objects.get('bodhi_body_lo')

# Vertex groups named like string_* mark the string connection faces. Report their centre.
groups = {}
if bow is not None and bow.type == 'MESH':
    for vg in bow.vertex_groups:
        if 'string' not in vg.name.lower():
            continue
        members = [v.co for v in bow.data.vertices
                   if any(g.group == vg.index and g.weight > 0 for g in v.groups)]
        if not members:
            groups[vg.name] = {'vertices': 0}
            continue
        sx = sum(v.x for v in members) / len(members)
        sy = sum(v.y for v in members) / len(members)
        sz = sum(v.z for v in members) / len(members)
        world = bow.matrix_world @ Vector((sx, sy, sz))
        groups[vg.name] = {
            'vertices': len(members),
            'world': [round(c, 5) for c in world],
            'local': [round(sx, 5), round(sy, 5), round(sz, 5)],
        }

bow_info = None
if bow is not None:
    bow_info = {
        'location': [round(c, 5) for c in bow.location],
        'rotation_euler': [round(c, 5) for c in bow.rotation_euler],
        'scale': [round(c, 5) for c in bow.scale],
        'dimensions': [round(c, 5) for c in bow.dimensions],
    }

result = {'anchors': anchors, 'string_groups': groups, 'bow_lo': bow_info}
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
print(json.dumps(result, indent=2))
