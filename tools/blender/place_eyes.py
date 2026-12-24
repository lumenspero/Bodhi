"""M0.4 — locate the painted eyes, cut them out of the split parts, and place glowing eye meshes.

Pass 1 (M0.2 low-poly blend + colour PNG): glowing orange blobs in the colour map become candidate
  eye sites. Nearby blobs are merged. Each site's UV centre is mapped onto the mesh through its UV
  triangle (barycentric), giving centre, normal and radius.
Pass 2 (M0.3 split blend): remove faces within each site's cut radius, cap the holes, add one
  emissive eye mesh per site.

Dry run (default in review): writes the candidate sites and marker renders, saves nothing else.
    blender -b -P tools/blender/place_eyes.py -- --low-blend assets/work/bodhi_body_lp.blend --parts-blend assets/work/bodhi_parts.blend --out-dir assets/work --dry-run --render-dir docs/progress
Full run (after the candidates are confirmed):
    blender -b -P tools/blender/place_eyes.py -- --low-blend assets/work/bodhi_body_lp.blend --parts-blend assets/work/bodhi_parts.blend --out-dir assets/work --render-dir docs/progress --keep-sites 0,1,2,3,4,5

Outputs: <out-dir>/M0.4_eye_candidates.json, <out-dir>/bodhi_parts_eyes.blend, <out-dir>/M0.4_eyes_stats.json,
         <render-dir>/M0.4_markers_*.png
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="M0.4 eye placement")
    p.add_argument("--low-blend", required=True, type=Path)
    p.add_argument("--parts-blend", required=True, type=Path)
    p.add_argument("--colour-png", type=Path, default=Path("assets/work/textures/bodhi_body_color.png"))
    p.add_argument("--out-dir", required=True, type=Path)
    p.add_argument("--render-dir", type=Path, default=None)
    p.add_argument("--min-eye-cells", type=int, default=6, help="smallest glowing blob, in 8 px coarse cells")
    p.add_argument("--merge-uv", type=float, default=0.02, help="merge blobs whose UV centres are closer than this")
    p.add_argument("--keep-sites", type=str, default="", help="comma-separated candidate indices to keep in a full run")
    p.add_argument("--eye-glow", type=float, default=8.0)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--split-stats", type=Path, default=Path("assets/work/M0.3_split_stats.json"), help="M0.3 stats holding the hand seeds")
    p.add_argument("--face-pixel", type=str, default="", help="x,y pixel of the face glow in the 1024 px front render")
    return p.parse_args(argv)


def glow_blobs(png: Path, min_cells: int) -> list[dict[str, object]]:
    """Glowing orange blobs from the colour PNG, merged by UV proximity. Returns UV centres."""
    img = bpy.data.images.load(str(png.resolve()), check_existing=False)
    img.colorspace_settings.name = "sRGB"
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    px = px.reshape(h, w, 4)
    r, g, b = px[..., 0], px[..., 1], px[..., 2]
    # Diagnostic: what Blender actually sees in the colour PNG (linear values expected for sRGB images).
    print(f"[M0.4] image {w}x{h}; R max {r.max():.3f}, p99.9 {np.percentile(r, 99.9):.3f}; "
          f"pixels R>0.3: {int((r > 0.3).sum())}, R>0.5: {int((r > 0.5).sum())}, R>0.6: {int((r > 0.6).sum())}")
    idx = int(np.argmax(r))
    yy, xx = divmod(idx, w)
    print(f"[M0.4] brightest-red pixel RGB {px[yy, xx, :3].round(3).tolist()}")
    # Painted eyes are orange (brightest sample G/R ~0.71), so the green-to-red band must include ~0.7.
    mask = (r > 0.6) & (g / (r + 1e-3) > 0.4) & (g / (r + 1e-3) < 0.9) & (b / (r + 1e-3) < 0.35)

    k = 8
    coarse = mask.reshape(h // k, k, w // k, k).any(axis=(1, 3))
    H, W = coarse.shape
    lab = np.zeros((H, W), dtype=np.int32)
    blobs: list[dict[str, object]] = []
    for y0 in range(H):
        for x0 in range(W):
            if not coarse[y0, x0] or lab[y0, x0]:
                continue
            cells: list[tuple[int, int]] = []
            stack = [(y0, x0)]
            lab[y0, x0] = len(blobs) + 1
            while stack:
                y, x = stack.pop()
                cells.append((y, x))
                for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < H and 0 <= nx < W and coarse[ny, nx] and not lab[ny, nx]:
                        lab[ny, nx] = len(blobs) + 1
                        stack.append((ny, nx))
            if len(cells) >= min_cells:
                cy = np.mean([c[0] for c in cells]) + 0.5
                cx = np.mean([c[1] for c in cells]) + 0.5
                blobs.append({"u": float(cx * k / w), "v": float(cy * k / h), "cells": len(cells)})
    return blobs


def merge_blobs(blobs: list[dict[str, object]], merge_uv: float) -> list[dict[str, object]]:
    merged: list[dict[str, object]] = []
    for b in sorted(blobs, key=lambda d: -int(d["cells"])):
        for m in merged:
            if math.hypot(float(m["u"]) - float(b["u"]), float(m["v"]) - float(b["v"])) < merge_uv:
                total = int(m["cells"]) + int(b["cells"])
                m["u"] = (float(m["u"]) * int(m["cells"]) + float(b["u"]) * int(b["cells"])) / total
                m["v"] = (float(m["v"]) * int(m["cells"]) + float(b["v"]) * int(b["cells"])) / total
                m["cells"] = total
                break
        else:
            merged.append(dict(b))
    return merged


def uv_to_surface(low: bpy.types.Object, u: float, v: float) -> tuple[Vector, Vector, float] | None:
    """Map a UV point to (3D position, face normal, surface-to-UV scale) via its containing triangle."""
    mesh = low.data
    loop_start = np.empty(len(mesh.polygons), dtype=np.int64)
    mesh.polygons.foreach_get("loop_start", loop_start)
    uv = np.empty(len(mesh.loops) * 2, dtype=np.float64)
    mesh.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    loop_vi = np.empty(len(mesh.loops), dtype=np.int64)
    mesh.loops.foreach_get("vertex_index", loop_vi)
    tl = loop_start[:, None] + np.arange(3)[None, :]
    A, B, C = uv[tl[:, 0]], uv[tl[:, 1]], uv[tl[:, 2]]
    v0, v1 = B - A, C - A
    v2 = np.stack([u - A[:, 0], v - A[:, 1]], axis=1)
    den = v0[:, 0] * v1[:, 1] - v1[:, 0] * v0[:, 1]
    ok = np.abs(den) > 1e-12
    with np.errstate(divide="ignore", invalid="ignore"):
        sb = (v2[:, 0] * v1[:, 1] - v1[:, 0] * v2[:, 1]) / den
        tb = (v0[:, 0] * v2[:, 1] - v2[:, 0] * v0[:, 1]) / den
    inside = np.flatnonzero(ok & (sb >= -1e-6) & (tb >= -1e-6) & (sb + tb <= 1 + 1e-6))
    if inside.size == 0:
        # Direct hits only: nearest-triangle fallbacks collapsed onto one torso point, so they are rejected.
        return None
    i = int(inside[0])
    co = np.array([vtx.co[:] for vtx in mesh.vertices], dtype=np.float64)
    s_, t_ = float(sb[i]), float(tb[i])
    pos = co[loop_vi[tl[i, 0]]] * (1 - s_ - t_) + co[loop_vi[tl[i, 1]]] * s_ + co[loop_vi[tl[i, 2]]] * t_
    poly = mesh.polygons[i]
    area_uv = 0.5 * abs(float(den[i]))
    scale = math.sqrt(poly.area / max(area_uv, 1e-12))
    return Vector(pos.tolist()), Vector(poly.normal), scale


def face_pixel_site(low: bpy.types.Object, px: float, py: float, distance: float, height: float, radius: float) -> dict[str, object]:
    """Cast a ray from the front camera (same pose as render_marked) through a render pixel; first hit is the eye."""
    target = Vector((0.0, 0.0, 0.0))
    cam_loc = target + Vector((0.0, -distance, height))
    half = 18.0 / 50.0  # 36 mm sensor at 50 mm lens, square image
    local = Vector(((px - 512) / 512 * half, (512 - py) / 512 * half, -1.0))
    rot = (target - cam_loc).to_track_quat("-Z", "Y").to_matrix()
    direction = (rot @ local).normalized()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    hit, loc, nrm, _idx, obj, _mat = bpy.context.scene.ray_cast(depsgraph, cam_loc, direction)
    if not hit:
        raise SystemExit(f"[M0.4] face pixel ({px},{py}) ray missed the body")
    print(f"[M0.4] face pixel ({px:.0f},{py:.0f}) hit {obj.name} at {tuple(round(c, 4) for c in loc)}")
    return {"index": 100, "uv": [px / 1024, py / 1024], "cells": 0, "centre": list(loc), "radius": radius, "normal": list(nrm)}


def find_eye_sites(low: bpy.types.Object, png: Path, min_cells: int, merge_uv: float) -> list[dict[str, object]]:
    probe = bpy.data.images.load(str(png.resolve()), check_existing=False)
    w = probe.size[0]
    bpy.data.images.remove(probe)
    blobs = merge_blobs(glow_blobs(png, min_cells), merge_uv)
    print(f"[M0.4] candidate glowing blobs after merge: {len(blobs)}")
    sites: list[dict[str, object]] = []
    for i, b in enumerate(blobs):
        hit = uv_to_surface(low, float(b["u"]), float(b["v"]))
        if hit is None:
            print(f"[M0.4]   candidate {i} at uv ({b['u']:.3f},{b['v']:.3f}): no triangle, skipped")
            continue
        pos, normal, scale = hit
        radius_uv = math.sqrt(int(b["cells"]) * 64 / math.pi) / w
        sites.append({
            "index": i,
            "uv": [round(float(b["u"]), 4), round(float(b["v"]), 4)],
            "cells": int(b["cells"]),
            "centre": [round(c, 5) for c in pos],
            "normal": [round(c, 4) for c in normal],
            "radius": round(radius_uv * scale, 5),
        })
    return sites


def add_markers(sites: list[dict[str, object]]) -> list[bpy.types.Object]:
    markers = []
    mat = bpy.data.materials.new("marker")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Emission Color"].default_value = (0.2, 1.0, 0.6, 1.0)
    bsdf.inputs["Emission Strength"].default_value = 12.0
    for s in sites:
        rad = max(float(s["radius"]) * 1.5, 0.02)
        bpy.ops.mesh.primitive_uv_sphere_add(radius=rad, location=Vector(s["centre"]))
        m = bpy.context.active_object
        m.name = f"marker_{s['index']}"
        m.data.materials.append(mat)
        markers.append(m)
        bpy.ops.object.text_add(location=Vector(s["centre"]) + Vector((0, 0, rad * 2.5)))
        t = bpy.context.active_object
        t.name = f"lbl_{s['index']}"
        t.data.body = str(s["index"])
        t.data.size = 0.08
        t.data.align_x = "CENTER"
        t.data.materials.append(mat)
        markers.append(t)
    return markers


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


def render_marked(scene: bpy.types.Scene, path: Path, distance: float, yaw: float) -> None:
    add_camera_and_light(scene, Vector((0, 0, 0)), distance, yaw, 1.5)
    cam = scene.camera
    for obj in bpy.data.objects:
        if obj.name.startswith("lbl_"):
            # Turn each label so its face points at the camera.
            obj.rotation_mode = "QUATERNION"
            obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(cam.location - obj.location)
    scene.render.resolution_x = scene.render.resolution_y = 1024
    scene.render.image_settings.file_format = "PNG"
    scene.cycles.samples = 48
    scene.render.filepath = str(path.resolve())
    bpy.ops.render.render(write_still=True)


def cut_and_cap(obj: bpy.types.Object, sites: list[dict[str, object]], pad: float) -> int:
    mw = obj.matrix_world
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    centres = [Vector(s["centre"]) for s in sites]
    radii = [float(s["radius"]) * pad for s in sites]
    doomed = []
    for f in bm.faces:
        c = mw @ f.calc_center_median()
        if any((c - cc).length <= rr for cc, rr in zip(centres, radii)):
            doomed.append(f)
    if doomed:
        bmesh.ops.delete(bm, geom=doomed, context="FACES")
    boundary = [e for e in bm.edges if e.is_boundary]
    if boundary:
        bmesh.ops.holes_fill(bm, edges=boundary, sides=0)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return len(doomed)


def snap_to_surface(obj: bpy.types.Object, centre: list[float], radius: float) -> list[float]:
    """Move an eye centre onto its owner's surface, pushed out by half a radius along the normal.

    The candidate centres come from UV hits on the low-poly body and can sit 0.1 to 0.25 units
    off the arm surfaces, so the eye floated beside the hand. Face eyes are not snapped.
    """
    m = obj.matrix_world
    pts = [m @ v.co for v in obj.data.vertices]
    kd = KDTree(len(pts))
    for i, p in enumerate(pts):
        kd.insert(p, i)
    kd.balance()
    _, idx, _ = kd.find(Vector(centre))
    normal = (m.to_3x3() @ obj.data.vertices[idx].normal).normalized()
    return list(pts[idx] + normal * radius * 0.5)


def nearest_part(parts: list[bpy.types.Object], point: Vector) -> str:
    best, best_d = "", math.inf
    for obj in parts:
        mw = obj.matrix_world
        for v in obj.data.vertices:
            d = (mw @ v.co - point).length
            if d < best_d:
                best, best_d = obj.name, d
    return best


def eye_material(name: str, glow: float) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.05, 0.01, 0.0, 1.0)
    bsdf.inputs["Emission Color"].default_value = (1.0, 0.36, 0.12, 1.0)
    bsdf.inputs["Emission Strength"].default_value = glow
    return mat


def add_eye(site: dict[str, object], name: str, coll: bpy.types.Collection, glow: float) -> bpy.types.Object:
    radius = float(site["radius"]) * 0.8
    normal = Vector(site["normal"]).normalized()
    centre = Vector(site["centre"]) + normal * radius * 0.1
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=1.0, location=centre)
    eye = bpy.context.active_object
    eye.name = name
    eye.scale = (radius, radius, radius * 0.5)
    eye.rotation_euler = Vector((0, 0, 1)).rotation_difference(normal).to_euler()
    eye.data.materials.append(eye_material(f"{name}_mat", glow))
    for c in list(eye.users_collection):
        c.objects.unlink(eye)
    coll.objects.link(eye)
    return eye


def main() -> None:
    args = parse_args()
    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    bpy.ops.wm.open_mainfile(filepath=str(args.low_blend.resolve()))
    low = bpy.data.objects["bodhi_body_lo"]
    sites = find_eye_sites(low, args.colour_png, args.min_eye_cells, args.merge_uv)
    if args.face_pixel:
        fx, fy = (float(v) for v in args.face_pixel.split(","))
        sites.append(face_pixel_site(low, fx, fy, 9.0, 1.5, 0.03))
    for s in sites:
        print(f"[M0.4]   candidate {s['index']}: cells={s['cells']} uv={s['uv']} centre={s['centre']} radius={s['radius']}")
    (out_dir / "M0.4_eye_candidates.json").write_text(json.dumps(sites, indent=2) + "\n", encoding="utf-8")

    if args.dry_run:
        add_markers(sites)
        if args.render_dir is not None:
            args.render_dir.mkdir(parents=True, exist_ok=True)
            scene = bpy.context.scene
            render_marked(scene, args.render_dir / "M0.4_markers_front.png", 9.0, 0.0)
            render_marked(scene, args.render_dir / "M0.4_markers_side.png", 9.0, 90.0)
        print("[M0.4] dry run: candidates and marker renders written; nothing cut or placed")
        return

    keep = {int(x) for x in args.keep_sites.split(",") if x.strip()}
    sites = [s for s in sites if int(s["index"]) in keep]
    if not sites:
        raise SystemExit("no sites kept; pass --keep-sites with the candidate indices from the dry run")
    print(f"[M0.4] keeping {len(sites)} eye sites: {[s['index'] for s in sites]}")
    hand_seeds: list[list[float]] = []
    if args.split_stats.exists():
        hand_seeds = json.loads(args.split_stats.read_text(encoding="utf-8"))["seed_coords"]
        print(f"[M0.4] hand seeds from M0.3: {len(hand_seeds)}")

    bpy.ops.wm.open_mainfile(filepath=str(args.parts_blend.resolve()))
    # Real parts only: the body and five arms. The parts file also holds full-body copies (bodhi_body_lo/_lp) that must not be cut.
    parts = [o for o in bpy.data.objects if o.type == "MESH" and (o.name == "bodhi_body" or o.name.startswith("bodhi_arm_"))]
    print(f"[M0.4] parts: {[o.name for o in parts]}")
    coll = bpy.data.collections.get("bodhi_parts") or bpy.context.scene.collection
    stats: dict[str, object] = {"sites": len(sites), "faces_removed": {}, "eyes": {}}

    # Owners and snapped centres come first, so the cut below opens the hole where each eye sits.
    by_name = {o.name: o for o in parts}
    for s in sites:
        owner = nearest_part(parts, Vector(s["centre"]))
        if owner.startswith("bodhi_arm_") and hand_seeds:
            # M0.3 put one seed on each hand. Owner = nearest seed, because the eye's own surface was
            # dropped as a small island, so the nearest surviving vertex can belong to a neighbouring arm.
            owner = f"bodhi_arm_{int(np.argmin(np.linalg.norm(np.array(hand_seeds) - np.array(s['centre'][:]), axis=1)))}"
        s["owner"] = owner
        if owner.startswith("bodhi_arm_"):
            s["centre"] = snap_to_surface(by_name[owner], s["centre"], float(s["radius"]))

    for obj in parts:
        stats["faces_removed"][obj.name] = cut_and_cap(obj, sites, pad=1.15)
    for obj in parts:
        pts = np.array([(obj.matrix_world @ v.co)[:] for v in obj.data.vertices])
        print(f"[M0.4] {obj.name}: {len(pts)} verts, centroid {tuple(round(c, 3) for c in pts.mean(axis=0))}")
    for s in sites:
        c = Vector(s["centre"])
        dists = {}
        for obj in parts:
            pts = np.array([(obj.matrix_world @ v.co)[:] for v in obj.data.vertices])
            dists[obj.name] = round(float(np.min(np.linalg.norm(pts - np.array(c[:]), axis=1))), 4)
        print(f"[M0.4] site {s['index']} min distance per part: {dists}")
        owner = s["owner"]
        label = "eye_face" if owner == "bodhi_body" else f"eye_{owner.replace('bodhi_', '')}"
        name = f"{label}_{s['index']}"
        add_eye(s, name, coll, args.eye_glow)
        stats["eyes"][name] = {"owner_part": owner, "centre": s["centre"], "radius": round(float(s["radius"]) * 0.8, 5)}
    print(f"[M0.4] placed eyes: {list(stats['eyes'])}")

    bpy.ops.wm.save_as_mainfile(filepath=str((out_dir / "bodhi_parts_eyes.blend").resolve()))
    (out_dir / "M0.4_eyes_stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[M0.4] saved {out_dir / 'bodhi_parts_eyes.blend'}")


if __name__ == "__main__":
    main()
