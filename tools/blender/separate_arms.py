"""M0.3 — separate the five spectral arms from the low-poly body.

No hand-placed cuts. Steps:
  1. Arm faces: faces whose baked color (M0.2 'bake_color') is red-dominant, R - (G+B)/2 > --red-thr.
  2. Five seeds: farthest-point samples over arm vertices (seed 0 = arm vertex farthest from body centre).
  3. Each arm face joins the seed with the smallest geodesic distance along arm faces (multi-source Dijkstra).
  4. Each arm and the body become separate objects; cut rims are capped with holes_fill.

Run headless from the repo root (Blender 5.3):
    blender -b -P tools/blender/separate_arms.py -- --blend assets/work/bodhi_body_lp.blend --out-dir assets/work --red-thr 0.12 --render-dir docs/progress
Dry run (splits in memory, renders colored parts, writes stats; saves no blend):
    blender -b -P tools/blender/separate_arms.py -- --blend assets/work/bodhi_body_lp.blend --out-dir assets/work --dry-run --render-dir docs/progress

Outputs: <out-dir>/bodhi_parts.blend, <out-dir>/M0.3_split_stats.json, <render-dir>/M0.3_*.png
"""

from __future__ import annotations

import argparse
import heapq
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector

N_ARMS = 5


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="M0.3 arm separation")
    p.add_argument("--blend", required=True, type=Path)
    p.add_argument("--out-dir", required=True, type=Path)
    p.add_argument("--red-thr", type=float, default=0.2, help="chroma-normalised redness threshold: (R-(G+B)/2)/(R+G+B+0.02)")
    p.add_argument("--max-gr", type=float, default=0.3, help="arm faces must also have green-to-red ratio below this (rejects warm skin)")
    p.add_argument("--min-island", type=int, default=200, help="drop disconnected face islands smaller than this (palm and face eyes)")
    p.add_argument("--explode", type=float, default=0.35, help="explode distance for evidence render (scene units)")
    p.add_argument("--render-dir", type=Path, default=None)
    p.add_argument("--dry-run", action="store_true", help="split in memory and render, but save nothing as bodhi_parts.blend")
    return p.parse_args(argv)


def face_colour_stats(low: bpy.types.Object) -> tuple[np.ndarray, np.ndarray]:
    """Mean per-polygon (redness, green-to-red ratio), sampled from the baked color image at each loop's UV.

    Redness is chroma-normalised. Green-to-red separates the arms' dark, saturated red (G/R well below 0.5)
    from warm exposed skin (G/R around 0.6+), which also reads as red to the redness test alone.
    """
    mesh = low.data
    node = next(n for n in low.data.materials[0].node_tree.nodes if n.name == "bake_color")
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
    # Chroma-normalised redness: independent of brightness, so shaded red arm parts still count,
    # while black cloth (sum ~ 0) and grey shoes stay near 0.
    loop_red = (rgb[:, 0] - 0.5 * (rgb[:, 1] + rgb[:, 2])) / (rgb.sum(axis=1) + 0.02)
    loop_gr = rgb[:, 1] / (rgb[:, 0] + 0.02)

    loop_start = np.empty(len(mesh.polygons), dtype=np.int64)
    loop_total = np.empty(len(mesh.polygons), dtype=np.int64)
    mesh.polygons.foreach_get("loop_start", loop_start)
    mesh.polygons.foreach_get("loop_total", loop_total)
    red = np.add.reduceat(loop_red, loop_start) / loop_total
    gr = np.add.reduceat(loop_gr, loop_start) / loop_total
    return red, gr


def geodesic_labels(co: np.ndarray, faces: list[tuple[int, ...]], arm_idx: list[int], seeds: list[int]) -> dict[int, int]:
    """Multi-source Dijkstra over the arm sub-graph. Returns vertex -> seed label."""
    adj: dict[int, list[tuple[int, float]]] = defaultdict(list)
    for fi in arm_idx:
        f = faces[fi]
        for a, b in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0])):
            d = float(np.linalg.norm(co[a] - co[b]))
            adj[a].append((b, d))
            adj[b].append((a, d))

    dist: dict[int, float] = {}
    lab: dict[int, int] = {}
    pq: list[tuple[float, int, int]] = []
    for k, s in enumerate(seeds):
        dist[s] = 0.0
        lab[s] = k
        heapq.heappush(pq, (0.0, s, k))
    while pq:
        d, v, k = heapq.heappop(pq)
        if d > dist.get(v, math.inf):
            continue
        for u, w in adj[v]:
            nd = d + w
            if nd < dist.get(u, math.inf):
                dist[u] = nd
                lab[u] = k
                heapq.heappush(pq, (nd, u, k))
    return lab


def pick_seeds(co: np.ndarray, arm_verts: np.ndarray, body_centre: np.ndarray) -> list[int]:
    """One seed per hand: k-means over the distal arm vertices (outer 15% by distance from body centre).

    Hands are the farthest-apart arm regions, so clustering only the distal vertices avoids seeding the
    convergence zone, which is what left one hand without a seed in the first version.
    """
    d = np.linalg.norm(co[arm_verts] - body_centre, axis=1)
    cand = arm_verts[d >= np.percentile(d, 85)]
    pts = co[cand]

    centers = [pts[int(np.argmax(np.linalg.norm(pts - pts.mean(axis=0), axis=1)))]]
    for _ in range(N_ARMS - 1):
        dmin = np.min([np.linalg.norm(pts - c, axis=1) for c in centers], axis=0)
        centers.append(pts[int(np.argmax(dmin))])
    centers_arr = np.array(centers)
    for _ in range(50):
        lab = np.argmin(np.linalg.norm(pts[:, None, :] - centers_arr[None, :, :], axis=2), axis=1)
        new = np.array([pts[lab == k].mean(axis=0) if np.any(lab == k) else centers_arr[k] for k in range(N_ARMS)])
        if np.allclose(new, centers_arr):
            break
        centers_arr = new

    seeds: list[int] = []
    for k in range(N_ARMS):
        idx = np.flatnonzero(lab == k)
        if idx.size == 0:
            raise RuntimeError(f"k-means left hand cluster {k} empty; check --red-thr")
        j = idx[int(np.argmin(np.linalg.norm(pts[idx] - centers_arr[k], axis=1)))]
        seeds.append(int(cand[j]))
    return seeds


def drop_small_islands(bm: bmesh.types.BMesh, min_faces: int) -> int:
    """Delete edge-connected face islands smaller than min_faces. Returns faces removed.

    The painted palm and face eyes are the only glowing spots the low-poly cut leaves isolated.
    Their geometry is replaced by eye meshes in M0.4, so dropping these islands is intended.
    """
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
                # Pinch: the boundary touches itself here. Close the sub-loop and keep walking.
                loops.append(loop[j:])
                del loop[j + 1 :]
                continue
            loop.append(other)
        loops.append(loop)
    return loops


def cap_boundary(bm: bmesh.types.BMesh) -> int:
    """Close each open loop with a fan from the loop's centre.

    holes_fill left overlapping faces at the arm roots (non-manifold edges once triangulated).
    A centre fan gives one new face per boundary edge and no overlaps. Winding is fixed afterwards.
    """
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
    # The M0.2 blend also holds the 1.8M-tri high-poly source. It must not be visible or saved here:
    # it draws over the split and hides the arm colours.
    hi = bpy.data.objects.get("bodhi_body_hi")
    if hi is not None:
        bpy.data.objects.remove(hi, do_unlink=True)
    low = bpy.data.objects["bodhi_body_lo"]
    mesh = low.data
    mesh.calc_loop_triangles()

    red, gr = face_colour_stats(low)
    arm_face_mask = (red > args.red_thr) & (gr < args.max_gr)
    arm_idx = np.flatnonzero(arm_face_mask).tolist()
    body_idx = np.flatnonzero(~arm_face_mask).tolist()
    stats: dict[str, object] = {
        "red_thr": args.red_thr,
        "faces_total": len(mesh.polygons),
        "arm_faces": len(arm_idx),
        "body_faces": len(body_idx),
        "redness_p50": float(np.percentile(red, 50)),
        "redness_p90": float(np.percentile(red, 90)),
        "redness_p99": float(np.percentile(red, 99)),
        "max_gr": args.max_gr,
        "gr_p10_arm": float(np.percentile(gr[arm_face_mask], 10)) if arm_face_mask.any() else None,
        "gr_p50_arm": float(np.percentile(gr[arm_face_mask], 50)) if arm_face_mask.any() else None,
        "gr_p90_arm": float(np.percentile(gr[arm_face_mask], 90)) if arm_face_mask.any() else None,
        "gr_p50_redrejected": float(np.percentile(gr[(red > args.red_thr) & ~arm_face_mask], 50)) if ((red > args.red_thr) & ~arm_face_mask).any() else None,
    }
    print(f"[M0.3] arm faces {len(arm_idx):,} / {len(mesh.polygons):,} at thr {args.red_thr}")

    co = np.array([v.co[:] for v in mesh.vertices], dtype=np.float64)
    faces = [tuple(p.vertices) for p in mesh.polygons]
    arm_verts = np.unique(np.array([v for fi in arm_idx for v in faces[fi]], dtype=np.int64))
    body_centre = co.mean(axis=0)
    seeds = pick_seeds(co, arm_verts, body_centre)
    stats["seed_coords"] = [co[s].round(4).tolist() for s in seeds]
    print(f"[M0.3] seeds {stats['seed_coords']}")

    lab = geodesic_labels(co, faces, arm_idx, seeds)
    face_label = np.full(len(faces), -1, dtype=np.int64)
    for fi in arm_idx:
        votes = [lab[v] for v in faces[fi] if v in lab]
        if votes:
            face_label[fi] = max(set(votes), key=votes.count)
        else:  # arm face not reached from any seed: nearest seed by centroid
            c = co[list(faces[fi])].mean(axis=0)
            face_label[fi] = int(np.argmin([np.linalg.norm(c - co[s]) for s in seeds]))
    per_arm = {int(k): int((face_label == k).sum()) for k in range(N_ARMS)}
    stats["faces_per_arm"] = per_arm
    print(f"[M0.3] faces per arm {per_arm}")

    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    prefix = "M0.3_dryrun" if args.dry_run else "M0.3_split"

    scene = bpy.context.scene
    coll = bpy.data.collections.new("bodhi_parts")
    scene.collection.children.link(coll)
    low.hide_set(True)
    low.hide_render = True

    palette = [(1.0, 0.22, 0.08), (1.0, 0.55, 0.10), (0.95, 0.10, 0.45), (0.85, 0.35, 0.90), (0.30, 0.55, 1.0)]
    parts: list[bpy.types.Object] = []
    part_stats: dict[str, object] = {}

    body_obj, body_removed = make_part(low, set(body_idx), "bodhi_body", coll, args.min_island)
    parts.append(body_obj)
    islands_removed: dict[str, int] = {"bodhi_body": body_removed}
    for k in range(N_ARMS):
        keep = set(np.flatnonzero(face_label == k).tolist())
        obj, removed = make_part(low, keep, f"bodhi_arm_{k}", coll, args.min_island)
        islands_removed[obj.name] = removed
        obj.data.materials.append(colored_material(f"arm_{k}_debug", palette[k], 2.0))
        parts.append(obj)
    body_obj.data.materials.append(colored_material("body_debug", (0.08, 0.08, 0.09), 0.0))

    for obj in parts:
        part_stats[obj.name] = {
            "tris": sum(len(p.vertices) - 2 for p in obj.data.polygons),
            "verts": len(obj.data.vertices),
            "open_edges_after_cap": open_edges(obj),
            "islands_removed_faces": islands_removed.get(obj.name, 0),
        }
    stats["parts"] = part_stats
    print(f"[M0.3] parts: {json.dumps(part_stats)}")

    # Write stats before any render, so a failed render never loses the numbers.
    (out_dir / f"{prefix}_stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[M0.3] stats written: {out_dir / f'{prefix}_stats.json'}")

    if args.render_dir is not None:
        args.render_dir.mkdir(parents=True, exist_ok=True)
        render(scene, args.render_dir / f"{prefix}_rest.png", Vector((0, 0, 0)), 9.0, 0.0, 1.5)
        render(scene, args.render_dir / f"{prefix}_rest_side.png", Vector((0, 0, 0)), 9.0, 90.0, 1.5)
        # Explode: each arm moves outward from the body centre.
        centre = Vector(body_centre.tolist())
        for obj in parts[1:]:
            d = obj.matrix_world.translation - centre
            obj.location += d.normalized() * args.explode
        render(scene, args.render_dir / f"{prefix}_exploded.png", Vector((0, 0, 0)), 11.0, 0.0, 1.5)
        render(scene, args.render_dir / f"{prefix}_exploded_side.png", Vector((0, 0, 0)), 11.0, 90.0, 1.5)

    if args.dry_run:
        (out_dir / f"{prefix}_stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
        print("[M0.3] dry run: renders and stats written, nothing saved to bodhi_parts.blend")
        return

    bpy.ops.wm.save_as_mainfile(filepath=str((out_dir / "bodhi_parts.blend").resolve()))
    (out_dir / "M0.3_split_stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[M0.3] saved {out_dir / 'bodhi_parts.blend'}")


if __name__ == "__main__":
    main()
