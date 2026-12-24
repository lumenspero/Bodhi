"""Combine the five idle arms and the body into one scene, then sweep every frame for collisions (M3.2).

Arms are listed left to right across the body: 4, 1, 2, 3, 0. Every arm's distal vertices are measured
against the body and against each other arm, every frame. The root bones of each arm (where the arm
joins the torso, and where the five arms overlap) are skipped, so the check reports real contact.
A near contact is a distal vertex closer than --clearance to the other part's surface. A penetration
is a distal vertex on the inside of the body.

The body is appended from --body-blend, object --body-object. The default is the arms-free body in
bodhi_parts.blend. bodhi_body_lp.blend is not used: its meshes already contain static copies of the
arms, which would collide with the animated ones.

Run from the repo root, starting from an empty scene:
    blender -b --factory-startup -P tools/blender/combine_idle_check.py -- \
        --anim-dir assets/work/anim --suffix loop --frames 1152 --step 2 \
        --out assets/work/anim/bodhi_loop_combined.blend \
        --report docs/progress/M3.2_loop_collisions.json

Penetration uses the sign of the normal at the nearest body point, so it assumes outward normals.
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ARM_ORDER = [4, 1, 2, 3, 0]  # left to right across the body


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--anim-dir", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--clearance", type=float, default=0.02, help="near-contact distance in scene units")
    p.add_argument("--frames", type=int, default=96)
    p.add_argument("--suffix", default="idle", help="arm file and action suffix: idle or loop")
    p.add_argument("--step", type=int, default=1, help="check every Nth frame")
    p.add_argument("--body-blend", type=Path, default=Path("assets/work/bodhi_parts.blend"))
    p.add_argument("--body-object", default="bodhi_body")
    p.add_argument("--skip-mesh", action="store_true", help="run only the finger capsule pass (fast)")
    p.add_argument("--no-proxies", action="store_true", help="do not add the coloured finger capsules")
    p.add_argument("--amber", type=float, default=0.03,
                   help="capsule gap below which a finger pair is amber (scene units); below 0 is red")
    p.add_argument("--radius-pct", type=float, default=0.75,
                   help="percentile of vertex distance used as each finger bone's capsule radius")
    p.add_argument("--root-bones", type=int, default=3,
                   help="spine bones at the root of each arm; their vertices are skipped in the check")
    args = p.parse_args(argv)
    # Blender resolves relative paths against its own folder, so make them absolute here.
    args.anim_dir = args.anim_dir.resolve()
    args.body_blend = args.body_blend.resolve()
    args.out = args.out.resolve()
    args.report = args.report.resolve()
    return args


def append_arm(k: int, anim_dir: Path, collection, suffix: str):
    path = anim_dir / f"bodhi_arm_{k}_{suffix}.blend"
    if not path.exists():
        raise SystemExit(f"[check] missing {path}")
    want_objs = [f"Armature {k}", f"bodhi_arm_{k}"]
    want_act = f"arm{k}_{suffix}"
    with bpy.data.libraries.load(str(path), link=False) as (src, dst):
        missing = [n for n in want_objs if n not in src.objects]
        if missing:
            raise SystemExit(f"[check] {path.name} lacks {missing}")
        if want_act not in src.actions:
            raise SystemExit(f"[check] {path.name} lacks action {want_act}")
        dst.objects = list(want_objs)
        dst.actions = [want_act]
    rig = next(o for o in dst.objects if o.type == "ARMATURE")
    mesh = next(o for o in dst.objects if o.type == "MESH")
    act = dst.actions[0]
    for o in (rig, mesh):
        collection.objects.link(o)
    rig.animation_data_create()
    rig.animation_data.action = act
    if hasattr(rig.animation_data, "action_slot") and rig.animation_data.action_slot is None and act.slots:
        rig.animation_data.action_slot = act.slots[0]
    return rig, mesh


def root_bone_names(rig, n):
    """The first n bones of the spine chain, from the single root down."""
    roots = [b for b in rig.data.bones if b.parent is None]
    if len(roots) != 1:
        raise SystemExit(f"[check] expected one root bone in {rig.name}, found {[b.name for b in roots]}")
    names, bone = [], roots[0]
    while len(names) < n and bone.name != "palm":
        names.append(bone.name)
        if len(bone.children) != 1:
            break
        bone = bone.children[0]
    return names


def root_mask(mesh, root_names):
    """True for vertices that are mostly weighted to the root bones (skipped in the check)."""
    root_idx = {vg.index for vg in mesh.vertex_groups if vg.name in root_names}
    return [sum(g.weight for g in v.groups if g.group in root_idx) >= 0.5 for v in mesh.data.vertices]


def append_body(path: Path, name: str, collection):
    if not path.exists():
        raise SystemExit(f"[check] missing body file {path}")
    with bpy.data.libraries.load(str(path), link=False) as (src, dst):
        if name not in src.objects:
            raise SystemExit(f"[check] {path.name} has no object {name!r}")
        dst.objects = [name]
    obj = dst.objects[0]
    collection.objects.link(obj)
    return obj


# ---------- finger capsule pass ----------

def seg_seg_distance(p1, q1, p2, q2):
    """Shortest distance between segments p1-q1 and p2-q2 (Ericson, Real-Time Collision Detection)."""
    d1, d2, r = q1 - p1, q2 - p2, p1 - p2
    a, e, f = d1.dot(d1), d2.dot(d2), d2.dot(r)
    eps = 1e-12
    if a <= eps and e <= eps:
        return (p1 - p2).length
    if a <= eps:
        s_, t_ = 0.0, min(1.0, max(0.0, f / e))
    else:
        c = d1.dot(r)
        if e <= eps:
            t_, s_ = 0.0, min(1.0, max(0.0, -c / a))
        else:
            b = d1.dot(d2)
            den = a * e - b * b
            s_ = min(1.0, max(0.0, (b * f - c * e) / den)) if den > eps else 0.0
            t_ = (b * s_ + f) / e
            if t_ < 0.0:
                t_, s_ = 0.0, min(1.0, max(0.0, -c / a))
            elif t_ > 1.0:
                t_, s_ = 1.0, min(1.0, max(0.0, (b - c) / a))
    return ((p1 + d1 * s_) - (p2 + d2 * t_)).length


def hand_tags(rig):
    """Hand bones with labels: palm, and f{finger}_{joint}. Fingers are sorted across the palm, f0 at
    the same end idle_arm.py calls the thumb end."""
    palm = rig.data.bones["palm"]
    chains = []
    for child in palm.children:
        chain, b = [child], child
        while len(b.children) == 1:
            b = b.children[0]
            chain.append(b)
        if len(chain) >= 2:
            chains.append(chain)
    head = rig.matrix_world @ palm.head_local
    axis = ((rig.matrix_world @ palm.tail_local) - head).normalized()
    perp = []
    for c in chains:
        tip = rig.matrix_world @ c[-1].tail_local - head
        perp.append(tip - axis * tip.dot(axis))
    mean = sum(perp, Vector((0.0, 0.0, 0.0))) / max(1, len(perp))
    lateral = axis.cross(mean).normalized()
    order = sorted(range(len(chains)), key=lambda i: perp[i].dot(lateral))
    tags = {"palm": "palm"}
    for fi, ci in enumerate(order):
        for j, b in enumerate(chains[ci]):
            tags[b.name] = f"f{fi}_{j}"
    return tags


def capsule_radii(rig, mesh, names, pct):
    """Radius per bone: a percentile of the distance from its dominantly weighted vertices to the bone."""
    gname = {vg.index: vg.name for vg in mesh.vertex_groups}
    segs = {n: (rig.matrix_world @ rig.data.bones[n].head_local,
                rig.matrix_world @ rig.data.bones[n].tail_local) for n in names}
    dists = {n: [] for n in names}
    for v in mesh.data.vertices:
        if not v.groups:
            continue
        g = max(v.groups, key=lambda g: g.weight)
        n = gname.get(g.group)
        if n not in segs:
            continue
        a, b = segs[n]
        p = mesh.matrix_world @ v.co
        ab = b - a
        t_ = 0.0 if ab.length_squared == 0 else max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
        dists[n].append((p - (a + ab * t_)).length)
    radii = {}
    for n, ds in dists.items():
        ds.sort()
        radii[n] = ds[min(len(ds) - 1, int(pct * len(ds)))] if ds else 0.01
    return radii


def hand_faces(mesh, tags):
    """Per vertex: dominant hand bone (or None). Hand polygons and the bone each one belongs to."""
    gname = {vg.index: vg.name for vg in mesh.vertex_groups}
    vbone = []
    for v in mesh.data.vertices:
        n = gname.get(max(v.groups, key=lambda g: g.weight).group) if v.groups else None
        vbone.append(n if n in tags else None)
    polys, fbone = [], []
    for p in mesh.data.polygons:
        names = [vbone[i] for i in p.vertices if vbone[i] is not None]
        if names:
            polys.append(tuple(p.vertices))
            fbone.append(max(set(names), key=names.count))
    hand_verts = [i for i, n in enumerate(vbone) if n is not None]
    return vbone, polys, fbone, hand_verts


def finger_pass(scene, arms, args):
    """Two stages per frame. Capsules are a quick screen: any arm pair whose capsules come within
    --amber goes on to the mesh test, which decides the band. Red: the hand surfaces intersect.
    Amber: a hand vertex is within --amber of the other hand's surface. Green: everything else."""
    tags, radii, hf = {}, {}, {}
    for k, (rig, mesh) in arms.items():
        tags[k] = hand_tags(rig)
        radii[k] = capsule_radii(rig, mesh, list(tags[k]), args.radius_pct)
        hf[k] = hand_faces(mesh, tags[k])
        print(f"[fingers] arm {k}: {len(tags[k])} hand bones, {len(hf[k][3])} hand vertices, "
              f"{len(hf[k][1])} hand faces")
    arm_pairs = [(a, b) for i, a in enumerate(ARM_ORDER) for b in ARM_ORDER[i + 1:]]
    csv_rows = ["frame,arm,bone,tag,head_x,head_y,head_z,tail_x,tail_y,tail_z,radius,capsule_gap,mesh_gap,band,against"]
    pair_frames = {f"arm{a}-arm{b}": {"red": [], "amber": []} for a, b in arm_pairs}
    bone_hits = {}
    history = {(k, n): [] for k in arms for n in tags[k]}
    rank = {"green": 0, "amber": 1, "red": 2}
    screened = 0
    for f in range(1, args.frames + 1, args.step):
        scene.frame_set(f)
        caps = {k: {n: (rig.matrix_world @ rig.pose.bones[n].head, rig.matrix_world @ rig.pose.bones[n].tail)
                    for n in tags[k]} for k, (rig, _) in arms.items()}
        cap_worst = {(k, n): float("inf") for k in arms for n in tags[k]}
        candidates = []
        for a, b in arm_pairs:
            pmin = float("inf")
            for na, (ha, ta) in caps[a].items():
                for nb, (hb, tb) in caps[b].items():
                    gap = seg_seg_distance(ha, ta, hb, tb) - radii[a][na] - radii[b][nb]
                    pmin = min(pmin, gap)
                    cap_worst[(a, na)] = min(cap_worst[(a, na)], gap)
                    cap_worst[(b, nb)] = min(cap_worst[(b, nb)], gap)
            if pmin < args.amber:
                candidates.append((a, b))

        band = {(k, n): "green" for k in arms for n in tags[k]}
        mesh_gap = {(k, n): float("inf") for k in arms for n in tags[k]}
        against = {(k, n): "" for k in arms for n in tags[k]}
        if candidates:
            screened += 1
            dg = bpy.context.evaluated_depsgraph_get()
            verts, trees = {}, {}
            for k in {x for pair in candidates for x in pair}:
                v, _ = world_geometry(arms[k][1], dg)
                if len(v) != len(arms[k][1].data.vertices):
                    raise SystemExit(f"[fingers] arm {k}: evaluated mesh changed vertex count")
                verts[k] = v
                trees[k] = BVHTree.FromPolygons(v, hf[k][1])

            def bump(k, n, b, other, gap):
                if rank[b] > rank[band[(k, n)]]:
                    band[(k, n)] = b
                if gap < mesh_gap[(k, n)]:
                    mesh_gap[(k, n)], against[(k, n)] = gap, other

            for a, b in candidates:
                key = f"arm{a}-arm{b}"
                overlaps = trees[a].overlap(trees[b])
                for ia, ib in overlaps:
                    na, nb = hf[a][2][ia], hf[b][2][ib]
                    bump(a, na, "red", f"arm{b}:{tags[b][nb]}", 0.0)
                    bump(b, nb, "red", f"arm{a}:{tags[a][na]}", 0.0)
                    hk = (a, tags[a][na], b, tags[b][nb])
                    bone_hits[hk] = bone_hits.get(hk, 0) + 1
                pmin = 0.0 if overlaps else float("inf")
                for src, dst in ((a, b), (b, a)):
                    for vi in hf[src][3]:
                        loc, _, fi, d = trees[dst].find_nearest(verts[src][vi], args.amber)
                        if loc is None:
                            continue
                        pmin = min(pmin, d)
                        ns, nd = hf[src][0][vi], hf[dst][2][fi]
                        bump(src, ns, "amber", f"arm{dst}:{tags[dst][nd]}", d)
                        bump(dst, nd, "amber", f"arm{src}:{tags[src][ns]}", d)
                if overlaps:
                    pair_frames[key]["red"].append(f)
                elif pmin < args.amber:
                    pair_frames[key]["amber"].append(f)

        for k in ARM_ORDER:
            for n, (h, t_) in caps[k].items():
                b = band[(k, n)]
                history[(k, n)].append((f, b))
                mg = mesh_gap[(k, n)]
                csv_rows.append(f"{f},{k},{n},{tags[k][n]},{h.x:.4f},{h.y:.4f},{h.z:.4f},"
                                f"{t_.x:.4f},{t_.y:.4f},{t_.z:.4f},{radii[k][n]:.4f},{cap_worst[(k, n)]:.4f},"
                                f"{'' if mg == float('inf') else f'{mg:.4f}'},{b},{against[(k, n)]}")
    print(f"[fingers] capsule screen sent {screened} of {len(range(1, args.frames + 1, args.step))} frames to the mesh test")
    return tags, radii, pair_frames, bone_hits, csv_rows, history


BAND_COLOURS = {"green": (0.15, 0.75, 0.25, 1.0), "amber": (1.0, 0.6, 0.0, 1.0), "red": (0.95, 0.1, 0.1, 1.0)}


def id_fcurves(idb):
    ad = idb.animation_data
    act = ad.action
    if hasattr(act, "fcurves"):
        return list(act.fcurves)
    curves = []
    for layer in act.layers:
        for strip in layer.strips:
            bag = strip.channelbag(ad.action_slot)
            if bag is not None:
                curves.extend(bag.fcurves)
    return curves


def capsule_mesh(name, length, radius):
    """Cylinder along -Y from the bone tail (a bone-parented object sits at the tail, Y along the bone)."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=radius, radius2=radius, depth=length)
    bmesh.ops.transform(bm, matrix=Matrix.Translation((0.0, -length / 2.0, 0.0)) @ Matrix.Rotation(-math.pi / 2, 4, "X"),
                        verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def add_band_proxies(scene, arms, tags, radii, history):
    """One coloured capsule per hand bone, parented to the bone. Its object colour is keyed to its
    band (green / amber / red) on every frame where the band changes, with constant interpolation."""
    coll = bpy.data.collections.new("finger_bands")
    scene.collection.children.link(coll)
    count = 0
    for k, (rig, mesh) in arms.items():
        mesh.color = (0.55, 0.55, 0.55, 1.0)
        for n, tag in tags[k].items():
            bone = rig.data.bones[n]
            obj = bpy.data.objects.new(f"band_arm{k}_{tag}", capsule_mesh(f"band_arm{k}_{tag}", bone.length, radii[k][n]))
            coll.objects.link(obj)
            obj.parent = rig
            obj.parent_type = "BONE"
            obj.parent_bone = n
            obj.matrix_parent_inverse = Matrix.Identity(4)
            obj.location = (0.0, 0.0, 0.0)
            obj.show_in_front = True
            last = None
            for f, band in history[(k, n)]:
                if band != last:
                    obj.color = BAND_COLOURS[band]
                    obj.keyframe_insert(data_path="color", frame=f)
                    last = band
            for fc in id_fcurves(obj):
                for kp in fc.keyframe_points:
                    kp.interpolation = "CONSTANT"
            count += 1
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.shading.type = "SOLID"
                        space.shading.color_type = "OBJECT"
    print(f"[fingers] added {count} coloured capsules in collection 'finger_bands'")


def runs_of(frames, step):
    out = []
    for f in frames:
        if out and f - out[-1][1] <= step:
            out[-1][1] = f
        else:
            out.append([f, f])
    return out


def world_geometry(obj, depsgraph):
    ev = obj.evaluated_get(depsgraph)
    me = ev.to_mesh()
    try:
        verts = [ev.matrix_world @ v.co for v in me.vertices]
        polys = [tuple(p.vertices) for p in me.polygons]
    finally:
        ev.to_mesh_clear()
    return verts, polys


def merged_geometry(objs, depsgraph):
    verts, polys = [], []
    for o in objs:
        v, p = world_geometry(o, depsgraph)
        off = len(verts)
        verts.extend(v)
        polys.extend(tuple(i + off for i in poly) for poly in p)
    return verts, polys


def contacts(points, tree, clearance, check_inside):
    """Nearest distance from points to tree, count within clearance, and count on the inside."""
    best, close, inside = float("inf"), 0, 0
    for p in points:
        loc, nrm, _, d = tree.find_nearest(p)
        if loc is None:
            continue
        best = min(best, d)
        if d < clearance:
            close += 1
        if check_inside and (p - loc).dot(nrm) < -1e-6:
            inside += 1
    return best, close, inside


def body_outward_fraction(objs, depsgraph):
    """Fraction of body faces whose normal points away from the body centre (1.0 means all outward)."""
    verts, polys = merged_geometry(objs, depsgraph)
    centre = Vector([sum(c) / len(verts) for c in zip(*verts)])
    good = 0
    for poly in polys:
        fc = sum((verts[i] for i in poly), Vector((0.0, 0.0, 0.0))) / len(poly)
        a, b, c = verts[poly[0]], verts[poly[1]], verts[poly[2]]
        n = (b - a).cross(c - a)
        if n.length > 0 and n.dot(fc - centre) > 0:
            good += 1
    return good / max(1, len(polys))


def rest_diagnostic(k, mesh, rig, skip_mask, body_tree, clearance, depsgraph):
    """Where the distal vertices that sit inside the body are, at the current frame."""
    names = {vg.index: vg.name for vg in mesh.vertex_groups}
    ev_verts, _ = world_geometry(mesh, depsgraph)
    root_head = rig.matrix_world @ rig.data.bones[root_bone_names(rig, 1)[0]].head_local
    hist, dists, inside_n = {}, [], 0
    for i, (v, s) in enumerate(zip(ev_verts, skip_mask)):
        if s:
            continue
        loc, nrm, _, d = body_tree.find_nearest(v)
        if loc is None or (v - loc).dot(nrm) >= -1e-6:
            continue
        inside_n += 1
        dists.append((v - root_head).length)
        vd = mesh.data.vertices[i]
        if vd.groups:
            best = max(vd.groups, key=lambda g: g.weight)
            hist[names.get(best.group, "?")] = hist.get(names.get(best.group, "?"), 0) + 1
    top = sorted(hist.items(), key=lambda kv: -kv[1])[:4]
    mean_d = round(sum(dists) / len(dists), 3) if dists else None
    print(f"[diag] arm {k}: inside distal verts {inside_n}; mean distance from root {mean_d}; "
          f"dominant bones {top}")
    return {"arm": k, "inside": inside_n, "mean_root_distance": mean_d, "dominant_bones": top}


def main() -> None:
    args = parse_args()
    scene = bpy.context.scene
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)

    leftovers = [o.name for o in bpy.data.objects
                 if o.name.startswith("bodhi_arm_") or o.name.startswith("Armature")]
    if leftovers:
        raise SystemExit(f"[check] the scene already has arm objects {leftovers}; open the body-only file")

    collection = bpy.data.collections.new("idle_check")
    scene.collection.children.link(collection)

    arms = {}
    for k in ARM_ORDER:
        arms[k] = append_arm(k, args.anim_dir, collection, args.suffix)
        print(f"[check] appended arm {k} (left-to-right position {ARM_ORDER.index(k)})")

    body_objs = [append_body(args.body_blend, args.body_object, collection)]
    print(f"[check] body from {args.body_blend.name}: {[(o.name, len(o.data.vertices)) for o in body_objs]}")

    scene.frame_start = 1
    scene.frame_end = args.frames
    scene.frame_set(1)
    dg = bpy.context.evaluated_depsgraph_get()
    body_verts, body_polys = merged_geometry(body_objs, dg)
    body_tree = BVHTree.FromPolygons(body_verts, body_polys)
    lo = [min(c) for c in zip(*body_verts)]
    hi = [max(c) for c in zip(*body_verts)]
    print(f"[check] body bbox min {tuple(round(x, 3) for x in lo)} max {tuple(round(x, 3) for x in hi)}")

    skip = {}
    for k in ARM_ORDER:
        rig, mesh = arms[k]
        names = root_bone_names(rig, args.root_bones)
        skip[k] = root_mask(mesh, names)
        kept = sum(1 for s in skip[k] if not s)
        print(f"[check] arm {k} root bones {names}; checked vertices {kept} of {len(skip[k])}")

    scene.frame_set(1)
    dg = bpy.context.evaluated_depsgraph_get()
    print(f"[diag] body faces facing outward: {body_outward_fraction(body_objs, dg):.3f}")
    diag = [rest_diagnostic(k, arms[k][1], arms[k][0], skip[k], body_tree, args.clearance, dg)
            for k in ARM_ORDER]

    tags, radii, pair_frames, bone_hits, csv_rows, history = finger_pass(scene, arms, args)
    if not args.no_proxies:
        add_band_proxies(scene, arms, tags, radii, history)
    finger_summary = {}
    for m in list(scene.timeline_markers):
        if m.name.startswith("RED ") or m.name.startswith("AMBER "):
            scene.timeline_markers.remove(m)
    for key, bands in pair_frames.items():
        red, amber = runs_of(bands["red"], args.step), runs_of(bands["amber"], args.step)
        finger_summary[key] = {"red_runs": red, "amber_runs": amber}
        if red or amber:
            print(f"[fingers] {key}: red {len(bands['red'])} frames {red[:8]}; "
                  f"amber {len(bands['amber'])} frames {amber[:8]}")
        for r0, r1 in red:
            scene.timeline_markers.new(f"RED {key} {r0}-{r1}", frame=r0)
        for r0, r1 in amber:
            scene.timeline_markers.new(f"AMBER {key} {r0}-{r1}", frame=r0)
    top = sorted(bone_hits.items(), key=lambda kv: -kv[1])[:12]
    for (a, ta, b, tb), n in top:
        print(f"[fingers] arm{a}:{ta} vs arm{b}:{tb} surfaces intersect on {n} face pairs (summed over frames)")
    csv_path = args.report.with_name(args.report.stem + "_fingers.csv")
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    csv_path.write_text("\n".join(csv_rows) + "\n", encoding="utf-8")
    print(f"[fingers] wrote per-bone XYZ and bands to {csv_path}")

    pairs = []
    for a in ARM_ORDER:
        pairs.append((f"arm{a}-body", "body", a, None))
    for i, a in enumerate(ARM_ORDER):
        for b in ARM_ORDER[i + 1 :]:
            pairs.append((f"arm{a}-arm{b}", "arm", a, b))

    rows = []
    if args.skip_mesh:
        pairs = []
    for f in (range(1, args.frames + 1, args.step) if not args.skip_mesh else []):
        scene.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        distal, trees = {}, {}
        for k in ARM_ORDER:
            _, mesh = arms[k]
            verts, polys = world_geometry(mesh, dg)
            distal[k] = [v for v, s in zip(verts, skip[k]) if not s]
            trees[k] = BVHTree.FromPolygons(verts, polys)

        row = {}
        for key, kind, a, b in pairs:
            if kind == "body":
                best, close, inside = contacts(distal[a], body_tree, args.clearance, True)
            else:
                best_ab, close_ab, _ = contacts(distal[a], trees[b], args.clearance, False)
                best_ba, close_ba, _ = contacts(distal[b], trees[a], args.clearance, False)
                best, close, inside = min(best_ab, best_ba), close_ab + close_ba, 0
            row[key] = {"min": round(best, 5), "close": close, "inside": inside}
        rows.append({"frame": f, "pairs": row})

    summary = {}
    for key, _, _, _ in pairs:
        best_row = min(rows, key=lambda r: r["pairs"][key]["min"])
        flagged = [r["frame"] for r in rows if r["pairs"][key]["close"] > 0 or r["pairs"][key]["inside"] > 0]
        summary[key] = {
            "min_distance": best_row["pairs"][key]["min"],
            "min_at_frame": best_row["frame"],
            "flagged_frames": flagged,
            "max_inside": max(r["pairs"][key]["inside"] for r in rows),
        }
        s = summary[key]
        print(f"[check] {key}: min {s['min_distance']} at frame {s['min_at_frame']}; "
              f"flagged frames {len(flagged)}; max inside {s['max_inside']}")

    scene.frame_set(1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({"clearance": args.clearance, "root_bones": args.root_bones,
                                       "order_left_to_right": ARM_ORDER,
                                       "rest_diagnostic": diag, "summary": summary,
                                       "fingers": {"amber": args.amber, "radii": radii,
                                                   "pairs": finger_summary,
                                                   "worst_bone_pairs": [[f"arm{a}:{ta}", f"arm{b}:{tb}", n]
                                                                        for (a, ta, b, tb), n in top]},
                                       "frames": rows}, indent=2), encoding="utf-8")
    print(f"[check] wrote {args.out} and {args.report}")


if __name__ == "__main__":
    main()
