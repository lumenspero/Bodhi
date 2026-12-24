"""Grow each arm's root into a tapered shoulder that ends at one shared point on the back.

Each arm from M0.3 ends in a flat cap fan (one centre vertex with 60-100 triangles). Its jagged
outline is the sawtooth seen at the stem. For each arm, separately:
  1. Delete the cap fan. Strip sawtooth teeth (triangles with two open edges) from the hole edge.
  2. Order the hole edge into a loop and smooth its outline.
  3. Sweep rings from that loop to the shared nexus, tapering as they go and kept clear of the
     body surface, then close the last ring to a point at the nexus.

All five arms end at the same nexus, so they read as growing from one point in the middle of the
back. The arms stay as separate objects (bodhi_arm_0..4), each a closed mesh.

Run from the repo root:
  blender -b -P tools\\blender\\shoulder_arms.py -- --assembled <blend> --out <blend> --render-dir <dir>
      [--steps 10] [--end-scale 0.03] [--taper-power 1.0] [--lift 0.03] [--nexus-drop 0.14] [--min-clear 0.45] [--seam-rings 4] [--relax-iters 8] [--stats <json>]

Input is the assembled figure (body + five arms at rest), not the merged or split files.
Paths are resolved to absolute (Blender on Windows resolves relative paths from the drive root).
"""

import argparse
import json
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ARMS = [f"bodhi_arm_{i}" for i in range(5)]
BODY_NAMES = ("bodhi_body_lo", "bodhi_body")


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--assembled", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--render-dir", required=True)
    p.add_argument("--steps", type=int, default=10)
    p.add_argument("--end-scale", type=float, default=0.03)
    p.add_argument("--taper-power", type=float, default=1.0)
    p.add_argument("--lift", type=float, default=0.03)
    p.add_argument("--nexus-drop", type=float, default=0.14)
    p.add_argument("--min-clear", type=float, default=0.45)
    p.add_argument("--seam-rings", type=int, default=4)
    p.add_argument("--relax-iters", type=int, default=8)
    p.add_argument("--stats", default=None)
    a = p.parse_args(argv)
    a.assembled = Path(a.assembled).resolve()
    a.out = Path(a.out).resolve()
    a.render_dir = Path(a.render_dir).resolve()
    if a.stats:
        a.stats = Path(a.stats).resolve()
    return a


def world_bm(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    return bm


def cap_centre(bm):
    """The cap fan centre: the vertex with by far the most faces."""
    return max(bm.verts, key=lambda v: len(v.link_faces))


def ring_of_cap(bm):
    c = cap_centre(bm)
    verts = {v for f in c.link_faces for v in f.verts if v is not c}
    return sum((v.co for v in verts), Vector()) / len(verts)


def strip_teeth(bm, passes=3):
    removed = 0
    for _ in range(passes):
        ears = [f for f in bm.faces if sum(1 for e in f.edges if e.is_boundary) >= 2]
        if not ears:
            break
        bmesh.ops.delete(bm, geom=ears, context="FACES")
        loose = [v for v in bm.verts if not v.link_faces]
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
        removed += len(ears)
    return removed


def ordered_loops(bm):
    """Boundary loops as ordered vertex lists, following each face's winding."""
    nxt = {}
    for e in bm.edges:
        if not e.is_boundary:
            continue
        f = e.link_faces[0]
        for loop in f.loops:
            if loop.edge is e:
                # Walk opposite to the face winding so new faces wind the same way as the arm.
                nxt.setdefault(loop.link_loop_next.vert, []).append(loop.vert)
    loops, seen = [], set()
    for start in list(nxt):
        if start in seen:
            continue
        chain, cur = [], start
        while cur not in seen and cur in nxt:
            seen.add(cur)
            chain.append(cur)
            cur = nxt[cur][0]
        if len(chain) > 2:
            loops.append(chain)
    return loops


def smooth_loop(points, iters=12):
    pts = [p.copy() for p in points]
    n = len(pts)
    for _ in range(iters):
        pts = [(pts[j - 1] + pts[j] * 2 + pts[(j + 1) % n]) / 4 for j in range(n)]
    return pts


def clear_of_body(tree, p, clearance):
    loc, nrm, _i, dist = tree.find_nearest(p)
    if loc is None:
        return p
    outside = (p - loc).dot(nrm) >= 0
    if outside and dist >= clearance:
        return p
    return loc + nrm * clearance


def shoulder(bm, tree, nexus, steps, end_scale, min_clear, seam_rings, relax_iters, taper_power):
    c = cap_centre(bm)
    cap_faces = list(c.link_faces)
    bmesh.ops.delete(bm, geom=cap_faces, context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    teeth = strip_teeth(bm)

    loops = ordered_loops(bm)
    loops.sort(key=len, reverse=True)
    main = loops[0]
    for extra in loops[1:]:  # small pinch holes, if any: close them flat
        edges = [e for v in extra for e in v.link_edges if e.is_boundary]
        bmesh.ops.holes_fill(bm, edges=list(set(edges)), sides=0)

    p0 = [v.co.copy() for v in main]
    c0 = sum(p0, Vector()) / len(p0)
    smooth = smooth_loop(p0)
    radius = sum((q - c0).length for q in smooth) / len(smooth)

    # Soften the edge itself halfway toward the smoothed outline.
    for v, q in zip(main, smooth):
        v.co = v.co.lerp(q, 0.5)

    new_faces = []
    prev = main
    for k in range(1, steps):
        t = k / steps
        scale = 1.0 - (1.0 - end_scale) * (t ** taper_power)
        shape = min(1.0, t * 3.0)
        centre = clear_of_body(tree, c0.lerp(nexus, t), radius * scale * min_clear)
        ring = []
        for j in range(len(main)):
            off = p0[j].lerp(smooth[j], 0.5 + 0.5 * shape) - c0
            ring.append(bm.verts.new(centre + off * scale))
        for j in range(len(ring)):
            jn = (j + 1) % len(ring)
            new_faces.append(bm.faces.new([prev[j], prev[jn], ring[jn], ring[j]]))
        prev = ring
    apex = bm.verts.new(nexus.copy())
    for j in range(len(prev)):
        jn = (j + 1) % len(prev)
        new_faces.append(bm.faces.new([prev[j], prev[jn], apex]))
    for f in bm.faces:
        f.smooth = True

    # Relax across the seam: the old edge loop, a few rings of the old arm behind it, and the
    # first new rings, so the arm surface flows into the shoulder without a crease.
    seam = set(main)
    region = set(seam)
    frontier = set(seam)
    for _ in range(seam_rings):
        frontier = {w for v in frontier for e in v.link_edges for w in e.verts} - region
        region |= frontier
    new_verts = {v for f in new_faces for v in f.verts}
    near_nexus = {v for v in new_verts if (v.co - nexus).length < radius * 0.6}
    relax = [v for v in region | new_verts if v not in near_nexus]
    for _ in range(relax_iters):
        bmesh.ops.smooth_vert(bm, verts=relax, factor=0.5,
                              use_axis_x=True, use_axis_y=True, use_axis_z=True)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return {
        "cap_faces_removed": len(cap_faces),
        "teeth_removed": teeth,
        "loop_verts": len(main),
        "extra_holes_filled": len(loops) - 1,
        "root_radius": round(radius, 4),
        "open_edges_after": sum(1 for e in bm.edges if e.is_boundary),
        "non_manifold_after": sum(1 for e in bm.edges if len(e.link_faces) > 2),
    }


def render(out_dir, nexus):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = scene.render.resolution_y = 800
    scene.render.image_settings.file_format = "PNG"
    for o in bpy.data.objects:
        if o.type == "MESH" and not o.name.startswith("bodhi_"):
            o.hide_render = True
    cam = bpy.data.objects.new("shoulder_cam", bpy.data.cameras.new("shoulder_cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    out_dir.mkdir(parents=True, exist_ok=True)
    views = {
        "back": ((0, 1, 0.35), 2.6),
        "back_close": ((0, 1, 0.3), 0.8),
        "back_left": ((-0.7, 1, 0.3), 0.9),
        "high": ((0, 0.6, 1), 1.0),
        "side": ((1, 0.15, 0.2), 1.2),
        "front": ((0, -1, 0.2), 2.6),
    }
    for name, (d, dist) in views.items():
        target = nexus if dist < 2 else Vector((0, 0, -0.1))
        cam.location = target + Vector(d).normalized() * dist
        cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(out_dir / f"shoulder_{name}.png")
        bpy.ops.render.render(write_still=True)


def main():
    a = parse_args()
    bpy.ops.wm.open_mainfile(filepath=str(a.assembled))
    body = next((bpy.data.objects[n] for n in BODY_NAMES if n in bpy.data.objects), None)
    arms = [bpy.data.objects.get(n) for n in ARMS]
    if body is None or None in arms:
        names = sorted(o.name for o in bpy.data.objects if o.type == "MESH")
        raise SystemExit(f"Need a body and bodhi_arm_0..4. Mesh objects: {names}")

    bbm = world_bm(body)
    tree = BVHTree.FromBMesh(bbm)
    bbm.free()

    # Nexus: middle of the back (x = 0), --nexus-drop below the arm caps, lifted off the surface.
    caps = []
    for arm in arms:
        bm = world_bm(arm)
        caps.append(ring_of_cap(bm))
        bm.free()
    mean = sum(caps, Vector()) / len(caps)
    loc, nrm, _i, _d = tree.find_nearest(Vector((0.0, mean.y, mean.z - a.nexus_drop)))
    nexus = loc + nrm * a.lift

    stats = {"nexus": [round(x, 4) for x in nexus]}
    for arm in arms:
        bm = world_bm(arm)
        stats[arm.name] = shoulder(
            bm, tree, nexus, a.steps, a.end_scale, a.min_clear, a.seam_rings, a.relax_iters, a.taper_power
        )
        arm.matrix_world.identity()
        bm.to_mesh(arm.data)
        bm.free()
        arm.data.update()

    a.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(a.out))
    print(f"[shoulder] {json.dumps(stats)}")
    if a.stats:
        a.stats.parent.mkdir(parents=True, exist_ok=True)
        a.stats.write_text(json.dumps(stats, indent=2))
    render(a.render_dir, nexus)


if __name__ == "__main__":
    main()
