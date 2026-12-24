"""BP0.3 — separate the Branch antlers and hip arrows from the low-poly body by glow colour.

Steps:
  1. Glow faces: baked colour is green-dominant, (G - (R+B)/2) / (R+G+B+0.02) > --green-thr.
  2. Glow components: edge-connected groups of glow faces.
  3. Antlers: large components whose centroid is above --antler-z.
     Arrows: smaller components below --antler-z.
     Everything else, including the small glowing eye patches inside the hood, stays on the body.
  4. Each part becomes an object; cut rims are capped with centre fans.

Dry run first: writes the component table and renders, saves no blend.

Run headless from the repo root (Blender 5.3):
    blender -b -P tools/blender/separate_branch.py -- --blend assets/work/branch_body/bodhi_body_lp.blend --out-dir assets/work/branch_body --dry-run --render-dir docs/progress/branch

Outputs: <out-dir>/BP0.3_split_stats.json (dry run prefix BP0.3_dryrun), <out-dir>/branch_parts.blend (not dry run),
         <render-dir>/BP0.3_*.png
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="BP0.3 Branch part separation")
    p.add_argument("--blend", required=True, type=Path)
    p.add_argument("--out-dir", required=True, type=Path)
    p.add_argument("--green-thr", type=float, default=0.15, help="glow test: (G-(R+B)/2)/(R+G+B+0.02)")
    p.add_argument("--antler-z", type=float, default=0.6, help="components above this centroid height (Blender Z) can be antlers")
    p.add_argument("--antler-min-faces", type=int, default=300, help="antler components must have at least this many faces")
    p.add_argument("--arrow-min-faces", type=int, default=10, help="arrow components must have at least this many faces")
    p.add_argument("--quiver-centre", type=str, default="-0.28,0.12,0.15", help="quiver box centre (Blender x,y,z)")
    p.add_argument("--quiver-half", type=str, default="0.15,0.12,0.30", help="quiver box half-size (Blender x,y,z)")
    p.add_argument("--body-min-island", type=int, default=50, help="drop body shells smaller than this (stray glow fragments that break rigging)")
    p.add_argument("--explode", type=float, default=0.25, help="explode distance for evidence render (scene units)")
    p.add_argument("--render-dir", type=Path, default=None)
    p.add_argument("--dry-run", action="store_true", help="classify and render only; save no blend")
    return p.parse_args(argv)


def face_green(low: bpy.types.Object) -> np.ndarray:
    """Mean per-polygon green score, sampled from the baked colour image at each loop's UV."""
    mesh = low.data
    node = next(n for n in mesh.materials[0].node_tree.nodes if n.name == "bake_color")
    img = node.image
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)

    uv = np.empty(len(mesh.loops) * 2, dtype=np.float32)
    mesh.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    xs = np.clip((uv[:, 0] * w).astype(np.int64), 0, w - 1)
    ys = np.clip((uv[:, 1] * h).astype(np.int64), 0, h - 1)
    rgb = px[ys, xs, :3]
    loop_green = (rgb[:, 1] - 0.5 * (rgb[:, 0] + rgb[:, 2])) / (rgb.sum(axis=1) + 0.02)

    loop_start = np.empty(len(mesh.polygons), dtype=np.int64)
    loop_total = np.empty(len(mesh.polygons), dtype=np.int64)
    mesh.polygons.foreach_get("loop_start", loop_start)
    mesh.polygons.foreach_get("loop_total", loop_total)
    return np.add.reduceat(loop_green, loop_start) / loop_total


def glow_components(faces: list[tuple[int, ...]], glow_idx: list[int]) -> list[list[int]]:
    """Edge-connected groups of glow faces (union-find over shared edges)."""
    glow = set(glow_idx)
    edge_faces: dict[tuple[int, int], list[int]] = defaultdict(list)
    for fi in glow_idx:
        vs = faces[fi]
        n = len(vs)
        for i in range(n):
            edge_faces[tuple(sorted((vs[i], vs[(i + 1) % n])))].append(fi)

    parent = {f: f for f in glow}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for flist in edge_faces.values():
        for other in flist[1:]:
            ra, rb = find(flist[0]), find(other)
            if ra != rb:
                parent[ra] = rb

    groups: dict[int, list[int]] = defaultdict(list)
    for f in glow:
        groups[find(f)].append(f)
    return list(groups.values())


def drop_small_islands(bm: bmesh.types.BMesh, min_faces: int) -> int:
    """Delete edge-connected face islands smaller than min_faces. min_faces 0 keeps everything."""
    if min_faces <= 0:
        return 0
    bm.faces.ensure_lookup_table()
    seen: set[int] = set()
    doomed: list[bmesh.types.BMFace] = []
    for start in bm.faces:
        if start.index in seen:
            continue
        seen.add(start.index)
        comp: list[bmesh.types.BMFace] = []
        stack = [start]
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.edges:
                for nf in e.link_faces:
                    if nf.index not in seen:
                        seen.add(nf.index)
                        stack.append(nf)
        if len(comp) < min_faces:
            doomed.extend(comp)
    if doomed:
        bmesh.ops.delete(bm, geom=doomed, context="FACES")
    return len(doomed)


def boundary_loops(bm: bmesh.types.BMesh) -> list[list[bmesh.types.BMVert]]:
    """Ordered vertex loops of the open boundary (one list per hole)."""
    remaining = {e for e in bm.edges if e.is_boundary}
    loops: list[list[bmesh.types.BMVert]] = []
    while remaining:
        e = remaining.pop()
        loop = [e.verts[0], e.verts[1]]
        while True:
            cur = loop[-1]
            nxt = next((ne for ne in cur.link_edges if ne in remaining), None)
            if nxt is None:
                break
            remaining.discard(nxt)
            other = nxt.other_vert(cur)
            if other in loop:
                j = loop.index(other)
                if j == 0:
                    break
                loops.append(loop[j:])
                del loop[j + 1 :]
                continue
            loop.append(other)
        loops.append(loop)
    return loops


def cap_boundary(bm: bmesh.types.BMesh) -> int:
    """Close each open loop with a fan from the loop's centre (one face per boundary edge, no overlaps)."""
    loops = boundary_loops(bm)
    capped = 0
    for loop in loops:
        if len(loop) < 3:
            continue
        centre = bm.verts.new(sum((v.co for v in loop), Vector((0.0, 0.0, 0.0))) / len(loop))
        n = len(loop)
        for i in range(n):
            bm.faces.new((centre, loop[i], loop[(i + 1) % n]))
        capped += 1
    bm.faces.ensure_lookup_table()
    if capped:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return capped


def make_part(src: bpy.types.Object, keep_faces: set[int], name: str, collection: bpy.types.Collection, min_island: int) -> tuple[bpy.types.Object, int]:
    bm = bmesh.new()
    bm.from_mesh(src.data)
    bm.faces.ensure_lookup_table()
    drop = [f for f in bm.faces if f.index not in keep_faces]
    bmesh.ops.delete(bm, geom=drop, context="FACES")
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    removed = drop_small_islands(bm, min_island)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    cap_boundary(bm)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.shade_smooth()
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    obj.matrix_world = src.matrix_world
    return obj, removed


def open_edges(obj: bpy.types.Object) -> int:
    bm = bmesh.new()
    try:
        bm.from_mesh(obj.data)
        return sum(1 for e in bm.edges if e.is_boundary)
    finally:
        bm.free()


def add_camera_and_light(scene: bpy.types.Scene, target: Vector, distance: float, yaw_deg: float, height: float) -> None:
    for stale in ("cam", "key"):
        if stale in bpy.data.objects:
            bpy.data.objects.remove(bpy.data.objects[stale], do_unlink=True)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.lens = 50
    scene.collection.objects.link(cam)
    yaw = math.radians(yaw_deg)
    cam.location = target + Vector((distance * math.sin(yaw), -distance * math.cos(yaw), height))
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    sun = bpy.data.objects.new("key", bpy.data.lights.new("key", "SUN"))
    sun.data.energy = 3.0
    scene.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(55), 0.0, math.radians(yaw_deg + 25))


def colored_material(name: str, rgb: tuple[float, float, float], emission: float) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Emission Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Emission Strength"].default_value = emission
    return mat


def render(scene: bpy.types.Scene, path: Path, target: Vector, distance: float, yaw: float, height: float) -> None:
    add_camera_and_light(scene, target, distance, yaw, height)
    scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.image_settings.file_format = "PNG"
    scene.cycles.samples = 48
    scene.render.filepath = str(path.resolve())
    bpy.ops.render.render(write_still=True)


def main() -> None:
    args = parse_args()
    bpy.ops.wm.open_mainfile(filepath=str(args.blend.resolve()))
    hi = bpy.data.objects.get("bodhi_body_hi")
    if hi is not None:
        bpy.data.objects.remove(hi, do_unlink=True)
    low = bpy.data.objects["bodhi_body_lo"]
    mesh = low.data

    green = face_green(low)
    glow_idx = np.flatnonzero(green > args.green_thr).tolist()
    co = np.array([v.co[:] for v in mesh.vertices], dtype=np.float64)
    faces = [tuple(p.vertices) for p in mesh.polygons]
    fc = np.array([co[list(f)].mean(axis=0) for f in faces])

    comps = glow_components(faces, glow_idx)
    antler_faces: list[int] = []
    arrow_faces: list[int] = []
    eye_faces: list[int] = []
    rows: list[dict[str, object]] = []
    for comp in sorted(comps, key=len, reverse=True):
        cen = fc[comp].mean(axis=0)
        if len(comp) >= args.antler_min_faces and cen[2] > args.antler_z:
            kind = "antlers"
            antler_faces += comp
        elif len(comp) >= args.arrow_min_faces and cen[2] <= args.antler_z:
            kind = "arrows"
            arrow_faces += comp
        else:
            kind = "eyes"
            eye_faces += comp
        rows.append({
            "faces": len(comp),
            "kind": kind,
            "centroid": [round(float(c), 3) for c in cen],
            "x_extent": round(float(np.ptp(fc[comp, 0])), 3),
        })

    antler_set = set(antler_faces)
    arrow_set = set(arrow_faces)
    eye_set = set(eye_faces)
    qcentre = np.array([float(v) for v in args.quiver_centre.split(",")])
    half = np.array([float(v) for v in args.quiver_half.split(",")])
    inside = np.all(np.abs(fc - qcentre) <= half, axis=1)
    quiver_set = {f for f in np.flatnonzero(inside).tolist() if f not in antler_set and f not in arrow_set and f not in eye_set}
    body_idx = [f for f in range(len(faces)) if f not in antler_set and f not in arrow_set and f not in eye_set and f not in quiver_set]
    stats: dict[str, object] = {
        "green_thr": args.green_thr,
        "antler_z": args.antler_z,
        "faces_total": len(faces),
        "glow_faces": len(glow_idx),
        "glow_components": len(comps),
        "antler_faces": len(antler_set),
        "arrow_faces": len(arrow_set),
        "eye_faces": len(eye_set),
        "quiver_faces": len(quiver_set),
        "body_faces": len(body_idx),
        "components_largest_first": rows[:40],
    }
    print(f"[BP0.3] glow faces {len(glow_idx):,}, components {len(comps)}, antlers {len(antler_set):,}, arrows {len(arrow_set):,}, body {len(body_idx):,}")

    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    prefix = "BP0.3_dryrun" if args.dry_run else "BP0.3"

    scene = bpy.context.scene
    coll = bpy.data.collections.new("branch_parts")
    scene.collection.children.link(coll)
    low.hide_set(True)
    low.hide_render = True

    body_obj, body_removed = make_part(low, set(body_idx), "branch_body", coll, args.body_min_island)
    antler_obj, _ = make_part(low, antler_set, "branch_antlers", coll, 0)
    arrow_obj, _ = make_part(low, arrow_set, "branch_arrows", coll, 0)
    eye_obj, _ = make_part(low, eye_set, "branch_eyes", coll, 0)
    quiver_obj, _ = make_part(low, quiver_set, "branch_quiver", coll, 0)
    parts = [body_obj, antler_obj, arrow_obj, eye_obj, quiver_obj]
    body_obj.data.materials.append(colored_material("body_debug", (0.08, 0.08, 0.09), 0.0))
    antler_obj.data.materials.append(colored_material("antlers_debug", (0.25, 1.0, 0.45), 2.0))
    arrow_obj.data.materials.append(colored_material("arrows_debug", (0.10, 0.85, 0.95), 2.0))
    eye_obj.data.materials.append(colored_material("eyes_debug", (1.0, 0.75, 0.2), 3.0))
    quiver_obj.data.materials.append(colored_material("quiver_debug", (0.55, 0.45, 0.25), 0.0))

    part_stats: dict[str, object] = {}
    for obj in parts:
        part_stats[obj.name] = {
            "tris": sum(len(p.vertices) - 2 for p in obj.data.polygons),
            "verts": len(obj.data.vertices),
            "open_edges_after_cap": open_edges(obj),
        }
    stats["parts"] = part_stats
    stats["body_stray_faces_removed"] = body_removed
    print(f"[BP0.3] parts: {json.dumps(part_stats)}")

    stats_path = out_dir / f"{prefix}_split_stats.json"
    stats_path.write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[BP0.3] stats written: {stats_path}")

    if args.render_dir is not None:
        args.render_dir.mkdir(parents=True, exist_ok=True)
        render(scene, args.render_dir / f"{prefix}_rest.png", Vector((0, 0, 0)), 9.0, 0.0, 1.5)
        render(scene, args.render_dir / f"{prefix}_rest_side.png", Vector((0, 0, 0)), 9.0, 90.0, 1.5)
        centre = Vector(co.mean(axis=0).tolist())
        for obj in parts[1:]:
            d = obj.matrix_world.translation - centre
            if d.length > 1e-6:
                obj.location += d.normalized() * args.explode
        render(scene, args.render_dir / f"{prefix}_exploded.png", Vector((0, 0, 0)), 11.0, 0.0, 1.5)
        render(scene, args.render_dir / f"{prefix}_exploded_side.png", Vector((0, 0, 0)), 11.0, 90.0, 1.5)
        qc = Vector(qcentre.tolist())
        render(scene, args.render_dir / f"{prefix}_quiver_back.png", qc, 1.8, 180.0, 0.0)
        render(scene, args.render_dir / f"{prefix}_quiver_side.png", qc, 1.8, 270.0, 0.0)

    if args.dry_run:
        print("[BP0.3] dry run: stats and renders written, nothing saved")
        return

    # Drop the full-resolution low object so the saved blend holds only the three parts.
    low_mesh = low.data
    bpy.data.objects.remove(low, do_unlink=True)
    bpy.data.meshes.remove(low_mesh)
    bpy.ops.wm.save_as_mainfile(filepath=str((out_dir / "branch_parts.blend").resolve()))
    print(f"[BP0.3] saved {out_dir / 'branch_parts.blend'}")


if __name__ == "__main__":
    main()
