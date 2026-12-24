"""BP0.7 / M4: combine the Mixamo-rigged Branch body with the animation clips
into one GLB (public/models/branch_player.glb).

The Mixamo files are not in the public repository (private_assets/ is git-ignored).

Run headless on the Blender machine:
  blender -b -P tools/blender/combine_branch_anim.py -- \
      --rigged "assets/work/mixamo/branch_body_rigged.fbx" \
      --clips-dir "private_assets/branch_animations" \
      --out "public/models/branch_player.glb" \
      --stats "assets/work/branch_anim_stats.json"

The clip map below sets the exported clip names. Every clip is exported In Place:
the script warns if the hips move horizontally by more than --root-tol metres.
"""
import argparse
import json
import os
import sys

import bpy
from mathutils import Matrix, Vector

# Clip name in the game -> Mixamo FBX file name (without .fbx)
CLIP_MAP = {
    "idle": "Standing Idle 01",
    "aim_hold": "Standing Aim Idle 01",
    "aim_walk_fwd": "Standing Aim Walk Forward",
    "aim_walk_back": "Standing Aim Walk Back",
    "aim_walk_left": "Standing Aim Walk Left",
    "aim_walk_right": "Standing Aim Walk Right",
    "run_fwd": "Standard Run",
    "run_back": "Running Backward",
    "strafe_left": "Left Strafe",
    "strafe_right": "Right Strafe",
    "run_stop": "Run To Stop",
    "drawn_run_fwd": "Standing Run Forward (1)",
    "drawn_run_back": "Standing Run Back",
    "drawn_run_left": "Standing Run Left",
    "drawn_run_right": "Standing Run Right",
    "equip_bow": "Standing Equip Bow",
    "unequip_bow": "Standing Disarm Bow (1)",
    "turn_left": "Standing Turn 90 Left",
    "turn_right": "Standing Turn 90 Right",
    "nock_draw": "Standing Draw Arrow",
    "release": "Standing Aim Recoil",
    "death_fwd": "Standing Death Forward 01",
    "death_back": "Standing Death Backward 01",
    "death_left": "Standing Death Left 01",
    "death_right": "Standing Death Right 01",
    "victory": "Victory",
}

HIPS = 'mixamorig:Hips'

# Rigid parts (not skinned) and the bone each one follows.
PART_BONES = {
    'branch_antlers': 'mixamorig:Head',
    'branch_quiver': 'mixamorig:Hips',
}


def parse_args():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument('--rigged', required=True)
    p.add_argument('--clips-dir', required=True)
    p.add_argument('--out', required=True)
    p.add_argument('--stats', required=True)
    p.add_argument('--parts-blend', default='assets/work/branch_body/branch_parts.blend',
                   help='blend with the separated antlers, eyes and quiver')
    p.add_argument('--root-tol', type=float, default=0.05,
                   help='max net horizontal hips drift (m) before a clip is flagged as not In Place')
    return p.parse_args(argv)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_fbx(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.fbx(filepath=path, use_anim=True,
                             ignore_leaf_bones=True, automatic_bone_orientation=False)
    return [o for o in bpy.data.objects if o not in before]


def find_armature(objs):
    for o in objs:
        if o.type == 'ARMATURE':
            return o
    raise RuntimeError('no armature in FBX')


def action_fcurves(action):
    """F-curves of an action. Blender 4.4+ stores them in layers > strips > channelbags."""
    if hasattr(action, 'fcurves'):  # Blender 4.3 and older
        return list(action.fcurves)
    curves = []
    for layer in action.layers:
        for strip in layer.strips:
            for cb in strip.channelbags:
                curves.extend(cb.fcurves)
    return curves


def hips_horizontal_drift(action, unit_scale):
    """Net horizontal hips drift over the clip, in metres: where the hips end
    compared with where they start on X and Z. A clip that is truly In Place
    returns to its starting spot, so drift stays near zero. Returns
    (drift, range), where range is how far the hips sway during the clip."""
    net = {}
    rng = {}
    for fc in action_fcurves(action):
        if fc.data_path == f'pose.bones["{HIPS}"].location' and fc.array_index in (0, 2):
            pts = sorted(fc.keyframe_points, key=lambda kp: kp.co[0])
            if not pts:
                continue
            vals = [kp.co[1] for kp in pts]
            net[fc.array_index] = vals[-1] - vals[0]
            rng[fc.array_index] = max(vals) - min(vals)
    if not net:
        return None, None
    drift = Vector((net.get(0, 0.0), 0.0, net.get(2, 0.0))).length * unit_scale
    sway = Vector((rng.get(0, 0.0), 0.0, rng.get(2, 0.0))).length * unit_scale
    return drift, sway


def append_parts(blend_path, names):
    """Append the named objects from the parts blend and link them into the scene."""
    blend_path = os.path.abspath(blend_path)  # Blender resolves relative library paths from the file, not the cwd
    with bpy.data.libraries.load(blend_path, link=False) as (data_from, data_to):
        missing = [n for n in names if n not in data_from.objects]
        if missing:
            raise RuntimeError(f'{blend_path} has no objects: {missing}')
        data_to.objects = list(names)
    objs = {}
    for o in data_to.objects:
        bpy.context.scene.collection.objects.link(o)
        objs[o.name] = o
    return objs


def reference_body_bounds(blend_path):
    """World bounds (lo, hi) of branch_body in the parts blend, without keeping the object."""
    blend_path = os.path.abspath(blend_path)
    with bpy.data.libraries.load(blend_path, link=False) as (data_from, data_to):
        if 'branch_body' not in data_from.objects:
            raise RuntimeError(f'{blend_path} has no branch_body object')
        data_to.objects = ['branch_body']
    ref = data_to.objects[0]
    corners = [ref.matrix_world @ Vector(c) for c in ref.bound_box]
    lo = Vector((min(v.x for v in corners), min(v.y for v in corners), min(v.z for v in corners)))
    hi = Vector((max(v.x for v in corners), max(v.y for v in corners), max(v.z for v in corners)))
    mesh = ref.data
    bpy.data.objects.remove(ref, do_unlink=True)
    bpy.data.meshes.remove(mesh)
    return lo, hi


def attach_to_bone(obj, rig, bone_name):
    """Rigid-skin obj to one bone: every vertex gets weight 1.0 on that bone, so the part
    follows the bone through the clips and keeps its rest-pose transform. Bone parenting is
    not used because the glTF exporter places bone-parented objects at an offset."""
    desired = obj.matrix_world.copy()
    obj.parent = rig
    obj.parent_type = 'OBJECT'
    obj.matrix_parent_inverse = rig.matrix_world.inverted()
    obj.matrix_basis = desired
    group = obj.vertex_groups.get(bone_name)
    if group is None:
        group = obj.vertex_groups.new(name=bone_name)
    group.add(list(range(len(obj.data.vertices))), 1.0, 'REPLACE')
    for mod in [m for m in obj.modifiers if m.type == 'ARMATURE']:
        obj.modifiers.remove(mod)
    arm = obj.modifiers.new(name='rig', type='ARMATURE')
    arm.object = rig


def main():
    args = parse_args()
    clear_scene()

    # 1. Rig and skinned mesh from the Mixamo rigged FBX.
    rig_objs = import_fbx(args.rigged)
    rig = find_armature(rig_objs)
    rig.name = 'branch_rig'

    stats = {'clips': {}, 'warnings': []}

    # 2. Each clip: import, keep its action under the game name, discard the imported rig.
    actions = {}
    for clip_name, mixamo_name in CLIP_MAP.items():
        path = os.path.join(args.clips_dir, mixamo_name + '.fbx')
        if not os.path.exists(path):
            stats['warnings'].append(f'missing clip file: {mixamo_name}.fbx')
            continue
        objs = import_fbx(path)
        src = find_armature(objs)
        if src.animation_data is None or src.animation_data.action is None:
            stats['warnings'].append(f'no action in {mixamo_name}.fbx')
            for o in objs:
                bpy.data.objects.remove(o, do_unlink=True)
            continue
        act = src.animation_data.action
        unit_scale = src.matrix_world.to_scale().x
        drift, sway = hips_horizontal_drift(act, unit_scale)
        frames = act.frame_range
        act.name = clip_name
        act.use_fake_user = True
        actions[clip_name] = act
        stats['clips'][clip_name] = {
            'source': mixamo_name,
            'armature_unit_scale': round(unit_scale, 6),
            'frames': [float(frames[0]), float(frames[1])],
            'hips_net_drift_m': None if drift is None else round(drift, 4),
            'hips_sway_range_m': None if sway is None else round(sway, 4),
        }
        if drift is not None and drift > args.root_tol:
            stats['warnings'].append(
                f'{clip_name}: hips drift {drift:.3f} m, not In Place; re-export In Place in Mixamo')
        for o in objs:
            if o is src:
                src.animation_data.action = None
            bpy.data.objects.remove(o, do_unlink=True)

    if not actions:
        raise RuntimeError('no clips loaded')

    # 3. Attach the rigid parts to their bones at the rest pose.
    parts = append_parts(args.parts_blend, list(PART_BONES))
    for part in parts.values():
        part.hide_set(False)
        part.hide_viewport = False
        part.hide_render = False
    body = next(o for o in rig_objs if o.type == 'MESH')
    corners = [body.matrix_world @ Vector(c) for c in body.bound_box]
    lo = Vector((min(v.x for v in corners), min(v.y for v in corners), min(v.z for v in corners)))
    hi = Vector((max(v.x for v in corners), max(v.y for v in corners), max(v.z for v in corners)))
    height = hi.z - lo.z
    stats['body_world_bounds_m'] = [[round(c, 4) for c in lo], [round(c, 4) for c in hi]]
    stats['body_height_m'] = round(height, 4)
    if not 0.5 < height < 3.0:
        raise RuntimeError(f'rig body is {height:.3f} m tall; the FBX unit scale looks wrong')

    # The parts blend and the rig body can differ in scale. Map the parts into the rig body's
    # space (uniform scale and centre alignment) so they sit on the body that is exported.
    ref_lo, ref_hi = reference_body_bounds(args.parts_blend)
    ref_height = ref_hi.z - ref_lo.z
    if ref_height <= 0:
        raise RuntimeError('reference body has no height')
    scale = height / ref_height
    ref_c = (ref_lo + ref_hi) / 2
    rig_c = (lo + hi) / 2
    to_rig = (Matrix.Translation(rig_c) @ Matrix.Diagonal(Vector((scale, scale, scale, 1.0)))
              @ Matrix.Translation(-ref_c))
    stats['parts_to_rig'] = {
        'scale': round(scale, 4),
        'ref_body_bounds_m': [[round(c, 4) for c in ref_lo], [round(c, 4) for c in ref_hi]],
    }

    stats['rig_world'] = {'translation': [round(c, 4) for c in rig.matrix_world.translation], 'scale': [round(c, 6) for c in rig.matrix_world.to_scale()]}
    stats['parts'] = {}
    target_world = {}
    for name, bone_name in PART_BONES.items():
        obj = parts[name]
        # The separation's evidence render moved each part's origin by --explode. Reset it.
        offset = obj.location.copy()
        if offset.length > 1e-4:
            stats['warnings'].append(
                f'{name}: origin was offset {offset.length:.3f} m (explode); reset to zero')
            obj.location = Vector((0.0, 0.0, 0.0))
        obj.matrix_world = to_rig @ obj.matrix_world
        target_world[name] = obj.matrix_world.copy()
        bpy.context.view_layer.update()
        # Geometry is stored in world space, so check its bounds, not the origin.
        pc = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
        p_lo = Vector((min(v.x for v in pc), min(v.y for v in pc), min(v.z for v in pc)))
        p_hi = Vector((max(v.x for v in pc), max(v.y for v in pc), max(v.z for v in pc)))
        centre = (p_lo + p_hi) / 2
        if not all(lo[i] - 0.3 <= centre[i] <= hi[i] + 0.3 for i in range(3)):
            raise RuntimeError(f'{name} centre {tuple(centre)} is outside the rig body bounds')
        # Export the part as its own GLB in the body's world space, unparented. The game
        # attaches it to the bone at load time, with offsets tuned on the debug page.
        obj.matrix_world = target_world[name]
        bpy.context.view_layer.update()
        part_path = os.path.join(os.path.dirname(os.path.abspath(args.out)), f'{name}_rest.glb')
        for o in bpy.data.objects:
            o.select_set(False)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.export_scene.gltf(filepath=part_path, export_format='GLB', use_selection=True,
                                  export_apply=False, export_yup=True)
        stats['parts'].setdefault(name, {})['glb'] = part_path
        ac = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
        a_lo = Vector((min(v.x for v in ac), min(v.y for v in ac), min(v.z for v in ac)))
        a_hi = Vector((max(v.x for v in ac), max(v.y for v in ac), max(v.z for v in ac)))
        stats['parts'][name] = {
            'bone': bone_name,
            'reset_offset_m': round(offset.length, 4),
            'world_bounds_m': [[round(c, 4) for c in p_lo], [round(c, 4) for c in p_hi]],
            'world_bounds_after_attach_m': [[round(c, 4) for c in a_lo], [round(c, 4) for c in a_hi]],
        }

    # 4. Leave the rig on the first clip so the default pose matches idle.
    first = next(iter(actions.values()))
    rig.animation_data_create()
    rig.animation_data.action = first

    # Every mesh in the scene, so an unexpected duplicate shows up in the stats.
    expected = {body.name} | set(PART_BONES)
    stats['scene_meshes'] = {}
    for o in bpy.data.objects:
        if o.type != 'MESH':
            continue
        stats['scene_meshes'][o.name] = {
            'hidden_in_view_layer': o.hide_get(),
            'hide_viewport': o.hide_viewport,
            'hide_render': o.hide_render,
            'parent': o.parent.name if o.parent else None,
            'verts': len(o.data.vertices),
        }
        if o.name not in expected:
            stats['warnings'].append(f'unexpected mesh in scene: {o.name} ({len(o.data.vertices)} verts)')

    # 5. Export the mesh, the rig, the parts, and every action as one GLB.
    for o in bpy.data.objects:
        o.select_set(False)
    for o in rig_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = rig
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=args.out,
        export_format='GLB',
        use_selection=True,
        export_animations=True,
        export_animation_mode='ACTIONS',
        export_skins=True,
        export_apply=False,
        export_yup=True,
    )

    stats['out'] = args.out
    stats['clip_count'] = len(actions)
    os.makedirs(os.path.dirname(os.path.abspath(args.stats)), exist_ok=True)
    with open(args.stats, 'w', encoding='utf-8') as f:
        json.dump(stats, f, indent=2)
    print(f'exported {len(actions)} clips to {args.out}')
    for w in stats['warnings']:
        print('WARNING', w)


if __name__ == '__main__':
    main()
