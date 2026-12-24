"""Build the long, snake-fed version of one Bodhi arm (M3.2 ground slam).

The visible arm is kept as it is. Its thin root taper (bone 'Bone', running into the nexus) is removed,
and the arm is extended backwards with copies of its own upper-arm section (geometry and UVs), each
twisted differently and overlapping the next a little. At rest the extension lies along a hidden path:
from the arm's first visible bone, through the nexus, forward into the torso, down through the seat
and into the ground. A chain of extension bones (E00 deepest .. En next to the arm) follows that path.
Moving the bones along the path feeds the arm out of the nexus without stretching anything.

Run with Blender (or bpy) on the arm's rig file:
    blender -b <arm rig.blend> -P tools/blender/build_long_arm.py -- --arm K --figure <figure.blend> \
        --out <long.blend> --report <report.json> [--render-dir <dir>]
"""

import argparse
import json
import math
import random
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--arm", type=int, required=True)
    p.add_argument("--figure", type=Path, required=True, help="figure file with the current body (bodhi_body)")
    p.add_argument("--extension", type=float, default=1.4, help="hidden extra length, scene units")
    p.add_argument("--bone-len", type=float, default=0.07, help="length of each extension bone")
    p.add_argument("--slab", default="0.04,0.28", help="section copied for the extension, measured from the cut")
    p.add_argument("--dark", type=float, default=40.0, help="atlas colour (max channel, 0-255) below which the arm counts as black")
    p.add_argument("--overlap", type=float, default=0.03)
    p.add_argument("--seed", type=int, default=11)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--render-dir", type=Path, default=None)
    p.add_argument("--arm-tex", type=Path, required=True, help="folder with the arm atlas (bodhi_body_color.png, bodhi_body_normal.png)")
    p.add_argument("--tex-out", type=Path, required=True, help="folder for the baked extension tile textures")
    p.add_argument("--tile-px", type=int, default=512, help="tile texture width (around the arm)")
    p.add_argument("--segs", type=int, default=40, help="points around the extension (same for every arm)")
    p.add_argument("--rings", type=int, default=90, help="rings along the extension (same for every arm)")
    p.add_argument("--bones", type=int, default=26, help="extension bones (same for every arm)")
    p.add_argument("--min-bend", type=float, default=0.2, help="tightest bend radius allowed on the rest path")
    p.add_argument("--width", type=float, default=0.069, help="extension radius, the same for every arm")
    a = p.parse_args(argv)
    a.figure, a.out, a.report = a.figure.resolve(), a.out.resolve(), a.report.resolve()
    a.arm_tex, a.tex_out = a.arm_tex.resolve(), a.tex_out.resolve()
    if a.render_dir:
        a.render_dir = a.render_dir.resolve()
    return a


def catmull_path(points, per=40):
    pts = [points[0] * 2 - points[1]] + list(points) + [points[-1] * 2 - points[-2]]
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        for j in range(per):
            t = j / per
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(points[-1].copy())
    return out


class Path3:
    """Polyline with arc length and parallel-transport frames. d = distance from the start; d < 0 runs
    straight on past the start, against the initial tangent."""

    def __init__(self, pts, normal0):
        self.p = pts
        self.s = [0.0]
        for a, b in zip(pts, pts[1:]):
            self.s.append(self.s[-1] + (b - a).length)
        self.t = []
        for i in range(len(pts)):
            a, b = pts[max(0, i - 1)], pts[min(len(pts) - 1, i + 1)]
            self.t.append((b - a).normalized())
        n = (normal0 - self.t[0] * normal0.dot(self.t[0])).normalized()
        self.n = [n]
        for i in range(1, len(pts)):
            n = self.n[-1]
            q = self.t[i - 1].rotation_difference(self.t[i])
            n = q @ n
            n = (n - self.t[i] * n.dot(self.t[i])).normalized()
            self.n.append(n)
        self.length = self.s[-1]

    def at(self, d):
        if d <= 0.0:
            return self.p[0] + self.t[0] * d, self.t[0], self.n[0]
        if d >= self.length:
            return self.p[-1] + self.t[-1] * (d - self.length), self.t[-1], self.n[-1]
        lo, hi = 0, len(self.s) - 1
        while hi - lo > 1:
            m = (lo + hi) // 2
            if self.s[m] <= d:
                lo = m
            else:
                hi = m
        u = (d - self.s[lo]) / max(1e-12, self.s[hi] - self.s[lo])
        t = self.t[lo].lerp(self.t[hi], u).normalized()
        n = self.n[lo].lerp(self.n[hi], u)
        n = (n - t * n.dot(t)).normalized()
        return self.p[lo].lerp(self.p[hi], u), t, n


def bake_tile(args, k, straight, src_me, H1, a1, ex1, ez1, s_end, tile, blend_len, ext_mat):
    """Bake colour and tangent normals from the straightened arm onto a tube that follows its own
    surface (no twist, no crossfade) over tile + blend, then crossfade the rows so the tile repeats."""
    import numpy as np
    scene = bpy.context.scene
    # Source: the straightened arm with the atlas material.
    src = bpy.data.meshes.new("bake_src")
    polys, flat_uv = src_me
    src.from_pydata([tuple(v) for v in straight], [], polys)
    src.uv_layers.new(name="UVMap")
    if flat_uv:
        src.uv_layers[0].data.foreach_set("uv", flat_uv)
    for p in src.polygons:
        p.use_smooth = True
    atlas = bpy.data.materials.new("bake_atlas")
    atlas.use_nodes = True
    nt = atlas.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    col = nt.nodes.new("ShaderNodeTexImage")
    col.image = bpy.data.images.load(str(args.arm_tex / "bodhi_body_color.png"), check_existing=True)
    nt.links.new(col.outputs["Color"], bsdf.inputs["Base Color"])
    nrm = nt.nodes.new("ShaderNodeTexImage")
    nrm.image = bpy.data.images.load(str(args.arm_tex / "bodhi_body_normal.png"), check_existing=True)
    nrm.image.colorspace_settings.name = "Non-Color"
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nrm.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    src.materials.append(atlas)
    src_ob = bpy.data.objects.new("bake_src", src)
    scene.collection.objects.link(src_ob)

    tri = BVHTree.FromPolygons(straight, polys)
    _mr = {}

    def mean_radius(sv):
        key = round(sv, 3)
        if key not in _mr:
            rs = []
            for j in range(24):
                ph = 2 * math.pi * j / 24
                h = tri.ray_cast(H1 + a1 * sv, ex1 * math.cos(ph) + ez1 * math.sin(ph), 0.5)
                if h[0] is not None:
                    rs.append(h[3])
            _mr[key] = sum(rs) / len(rs) if rs else 0.07
        return _mr[key]

    def bake_target(name, s_of_u, u0, u1, nv):
        """Tube on the arm surface for u in [u0, u1] at axial s_of_u(u), UV v = (u - u0) / (u1 - u0)."""
        nu = 96
        verts, faces, uvs = [], [], []
        for i in range(nv + 1):
            u = u0 + (u1 - u0) * i / nv
            for j in range(nu + 1):
                phi = 2 * math.pi * j / nu
                o = H1 + a1 * s_of_u(u)
                d = ex1 * math.cos(phi) + ez1 * math.sin(phi)
                hit = tri.ray_cast(o, d, 0.5)
                verts.append(o + d * (hit[3] if hit[0] is not None else 0.07))
        for i in range(nv):
            for j in range(nu):
                a = i * (nu + 1) + j
                faces.append((a, a + 1, a + nu + 2, a + nu + 1))
                uvs += [(j / nu, i / nv), ((j + 1) / nu, i / nv), ((j + 1) / nu, (i + 1) / nv), (j / nu, (i + 1) / nv)]
        me = bpy.data.meshes.new(name)
        me.from_pydata([tuple(v) for v in verts], [], faces)
        me.uv_layers.new(name="UVMap")
        me.uv_layers[0].data.foreach_set("uv", [c for t in uvs for c in t])
        for p in me.polygons:
            p.use_smooth = True
        ob = bpy.data.objects.new(name, me)
        scene.collection.objects.link(ob)
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        me.materials.append(mat)
        return ob, mat, node

    W = args.tile_px
    H = max(16, int(round(W * tile / (2 * math.pi * 0.08))))
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4

    def bake(kind, target):
        ob, mat, node = target
        hh = int(round(H * (ob["span"] / tile)))
        img = bpy.data.images.new(f"bake_{kind}", W, hh, alpha=False)
        if kind == "normal":
            img.colorspace_settings.name = "Non-Color"
        node.image = img
        mat.node_tree.nodes.active = node
        for o in bpy.context.view_layer.objects:
            o.select_set(False)
        src_ob.select_set(True)
        ob.select_set(True)
        bpy.context.view_layer.objects.active = ob
        if kind == "color":
            bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, use_selected_to_active=True,
                                cage_extrusion=0.02, max_ray_distance=0.06, margin=2)
        else:
            bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT", use_selected_to_active=True,
                                cage_extrusion=0.02, max_ray_distance=0.06, margin=2)
        px = np.empty(W * hh * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        return px.reshape(hh, W, 4)

    # Colour: the red skin after the cut, mirrored (colour has no direction, so mirroring leaves no line).
    col_t = bake_target("bake_col", lambda u: s_end + u, 0.0, tile, 64)
    col_t[0]["span"] = tile
    col = bake("color", col_t)
    # Normals: the arm's own continuation before the cut, plus a short band after it for the tile fade.
    nrm_t = bake_target("bake_nrm", lambda u: s_end - u, -blend_len, tile, 80)
    nrm_t[0]["span"] = tile + blend_len
    nrm = bake("normal", nrm_t)

    def row_at(img_, u, u0, span):
        f = (u - u0) / span * img_.shape[0] - 0.5
        i0 = int(max(0, min(img_.shape[0] - 1, math.floor(f))))
        i1 = min(img_.shape[0] - 1, i0 + 1)
        t = max(0.0, min(1.0, f - i0))
        return img_[i0] * (1 - t) + img_[i1] * t

    out = {"color": np.empty((H, W, 4), np.float32), "normal": np.empty((H, W, 4), np.float32)}
    for r in range(H):
        u = tile * (r + 0.5) / H
        c = row_at(col, u, 0.0, tile)
        n_ = row_at(nrm, u, -blend_len, tile + blend_len)
        if u > tile - blend_len:
            x = (u - (tile - blend_len)) / blend_len
            w = x * x * (3 - 2 * x)
            c = c * (1 - w) + row_at(col, tile - u, 0.0, tile) * w
            n_ = n_ * (1 - w) + row_at(nrm, u - tile, -blend_len, tile + blend_len) * w
        out["color"][r] = c
        out["normal"][r] = n_
    args.tex_out.mkdir(parents=True, exist_ok=True)
    names = {}
    Ht = H
    for kind, res in out.items():
        if kind == "normal":
            n = res[..., :3] * 2 - 1
            n /= np.maximum(1e-6, np.linalg.norm(n, axis=2, keepdims=True))
            res[..., :3] = n * 0.5 + 0.5
        img = bpy.data.images.new(f"bodhi_arm_{k}_ext_{kind}", W, Ht, alpha=False)
        if kind == "normal":
            img.colorspace_settings.name = "Non-Color"
        img.pixels.foreach_set(res.ravel())
        path = args.tex_out / f"bodhi_arm_{k}_ext_{kind}.png"
        img.filepath_raw = str(path)
        img.file_format = "PNG"
        img.save()
        names[kind] = img
    print(f"[long] baked extension tile {W}x{Ht} -> {args.tex_out}")

    # Extension material: the baked tile, repeating.
    ext_mat.use_nodes = True
    nt = ext_mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    c = nt.nodes.new("ShaderNodeTexImage")
    c.image = names["color"]
    c.extension = "REPEAT"
    nt.links.new(c.outputs["Color"], bsdf.inputs["Base Color"])
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = names["normal"]
    n.extension = "REPEAT"
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(n.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    for o in (src_ob, col_t[0], nrm_t[0]):
        bpy.data.objects.remove(o, do_unlink=True)


def add_nexus_mask(mat, rig):
    """Cut the material away where arm_s >= the rig's nexus_limit property (driven), so nothing behind
    the nexus is ever drawn. The slam animates rig["nexus_limit"] as the arm feeds out."""
    mat.use_nodes = True
    nt = mat.node_tree
    out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
    link = next((l for l in nt.links if l.to_node == out and l.to_socket.name == "Surface"), None)
    if link is None:
        return
    shader = link.from_socket
    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_name = "arm_s"
    attr.attribute_type = "GEOMETRY"
    lim = nt.nodes.new("ShaderNodeValue")
    lim.name = lim.label = "nexus_limit"
    fc = lim.outputs[0].driver_add("default_value")
    var = fc.driver.variables.new()
    var.name = "lim"
    var.type = "SINGLE_PROP"
    var.targets[0].id = rig
    var.targets[0].data_path = '["nexus_limit"]'
    fc.driver.expression = "lim"
    cmp_ = nt.nodes.new("ShaderNodeMath")
    cmp_.operation = "LESS_THAN"
    nt.links.new(attr.outputs["Fac"], cmp_.inputs[0])
    nt.links.new(lim.outputs[0], cmp_.inputs[1])
    clear = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.remove(link)
    nt.links.new(cmp_.outputs[0], mix.inputs[0])
    nt.links.new(clear.outputs[0], mix.inputs[1])
    nt.links.new(shader, mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs["Surface"])
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "DITHERED"


def main():
    args = parse_args()
    k = args.arm
    rig = bpy.data.objects[f"Armature {k}"]
    mesh = bpy.data.objects[f"bodhi_arm_{k}"]
    mw = rig.matrix_world
    bones = rig.data.bones
    root = next(b for b in bones if b.parent is None)
    b1 = root.children[0]
    root_name, b1_name = root.name, b1.name
    chain, b = [], b1
    while b.name != "palm":
        chain.append(b.name)
        b = b.children[0]
    H1 = mw @ b1.head_local
    N = mw @ root.head_local
    a1 = ((mw.to_3x3() @ (b1.tail_local - b1.head_local))).normalized()
    ex1 = (mw.to_3x3() @ b1.matrix_local.to_3x3() @ Vector((1, 0, 0))).normalized()

    # --- A. straighten the visible arm along its first visible bone, to cut a clean section.
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="POSE")
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
    bpy.context.view_layer.update()
    a_arm = (b1.tail_local - b1.head_local).normalized()
    for name in chain:
        pb = rig.pose.bones[name]
        rest = bones[name].matrix_local
        y = rest.to_3x3() @ Vector((0, 1, 0))
        rot = y.rotation_difference(a_arm).to_matrix() @ rest.to_3x3()
        head = pb.head.copy() if name == chain[0] else rig.pose.bones[bones[name].parent.name].tail.copy()
        pb.matrix = Matrix.Translation(head) @ rot.to_4x4()
        bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = mesh.evaluated_get(dg)
    me_s = ev.to_mesh()
    straight = [ev.matrix_world @ v.co for v in me_s.vertices]
    ev.to_mesh_clear()
    src_polys = [tuple(pp.vertices) for pp in mesh.data.polygons]
    src_uv = [c for l in mesh.data.uv_layers.active.data for c in l.uv] if mesh.data.uv_layers.active else None
    for pb in rig.pose.bones:
        pb.matrix_basis = Matrix.Identity(4)
    bpy.ops.object.mode_set(mode="OBJECT")

    ez1 = a1.cross(ex1).normalized() * -1.0  # bone frame: X, Y(a1), Z with Z = X x Y
    ex1 = (ex1 - a1 * ex1.dot(a1)).normalized()
    ez1 = ex1.cross(a1).normalized()
    s_a, s_b = (float(x) for x in args.slab.split(","))
    Ls = s_b - s_a
    coords = []
    for p in straight:
        d = p - H1
        s = d.dot(a1)
        r = d - a1 * s
        coords.append((s, r.dot(ex1), r.dot(ez1)))

    # --- A2. where does the black (hoodie-coloured) top of the arm end? Cut there.
    import numpy as np
    atlas = bpy.data.images.load(str(args.arm_tex / "bodhi_body_color.png"), check_existing=True)
    aw, ah = atlas.size
    apx = np.empty(aw * ah * 4, dtype=np.float32)
    atlas.pixels.foreach_get(apx)
    apx = apx.reshape(ah, aw, 4)
    uvd = mesh.data.uv_layers.active.data
    vlum = np.zeros(len(mesh.data.vertices))
    vcnt = np.zeros(len(mesh.data.vertices))
    for poly in mesh.data.polygons:
        for li, vi in zip(poly.loop_indices, poly.vertices):
            uu, vv = uvd[li].uv
            x = min(aw - 1, max(0, int(uu * aw)))
            y = min(ah - 1, max(0, int(vv * ah)))
            vlum[vi] += apx[y, x, :3].max()
            vcnt[vi] += 1
    vlum = vlum / np.maximum(vcnt, 1) * 255.0
    if atlas.colorspace_settings.name == "sRGB" and atlas.is_float:
        pass
    bins = {}
    for vi, (sv, _, _) in enumerate(coords):
        if sv >= 0.0:
            bins.setdefault(int(sv / 0.02), []).append(vlum[vi] < args.dark)
    s_cut = None
    for b0 in sorted(bins):
        run = [bins.get(b0 + i) for i in range(5)]
        if all(r and sum(r) / len(r) < 0.02 for r in run):
            s_cut = b0 * 0.02 + 0.02
            break
    if s_cut is None:
        raise SystemExit("[long] could not find where the black top of the arm ends")
    s_black = s_cut
    # Mean radius along the straightened arm, so the cut can sit past the upper-arm bulge and the tube
    # can hold one steady width.
    prof_tree = BVHTree.FromPolygons(straight, src_polys)
    ez_tmp = ex1.cross(a1).normalized()
    _rcache = {}

    def mean_r(sv):
        key = round(sv, 3)
        if key not in _rcache:
            rs = []
            for j in range(24):
                ph = 2 * math.pi * j / 24
                hit = prof_tree.ray_cast(H1 + a1 * sv, ex1 * math.cos(ph) + ez_tmp * math.sin(ph), 0.5)
                if hit[0] is not None:
                    rs.append(hit[3])
            _rcache[key] = sum(rs) / len(rs) if rs else 0.0
        return _rcache[key]

    prof = [(i * 0.02, mean_r(i * 0.02)) for i in range(45)]
    peak_s = max((p_ for p_ in prof if p_[0] <= 0.4), key=lambda p_: p_[1])[0]
    s_cut = None
    for sv, rv in prof:
        if sv < max(s_black, peak_s):
            continue
        ahead = sorted(r_ for s_, r_ in prof if sv <= s_ <= sv + 0.24)
        if rv <= 1.05 * ahead[len(ahead) // 2]:
            s_cut = sv
            break
    if s_cut is None:
        s_cut = max(s_black, peak_s) + 0.1
    # If the arm is still noticeably thicker than the shared width here, cut further along.
    while args.width > 0 and mean_r(s_cut) > 1.1 * args.width and s_cut < 0.7:
        s_cut = round(s_cut + 0.02, 3)
    R_arm = mean_r(s_cut)
    R_target = args.width if args.width > 0 else R_arm
    print(f"[long] arm {k}: black ends {s_black:.2f}, bulge peaks {peak_s:.2f}; cut at {s_cut:.2f}, arm width there {R_arm:.3f}, extension width {R_target:.3f}")
    rest_chain, cum = [], 0.0
    for name in chain:
        bh, bt = mw @ bones[name].head_local, mw @ bones[name].tail_local
        rest_chain.append((name, bh, bt, cum, (bt - bh).length))
        cum += (bt - bh).length
    cj = next(i for i, c in enumerate(rest_chain) if c[3] + c[4] > s_cut)
    cname, chead, ctail, ccum, clen = rest_chain[cj]
    a_c = (ctail - chead).normalized()
    Hc = chead + a_c * (s_cut - ccum)
    y_rest = (mw.to_3x3() @ bones[cname].matrix_local.to_3x3() @ Vector((0, 1, 0))).normalized()
    Rj = y_rest.rotation_difference(a1)
    normal0 = Rj.inverted() @ ex1
    print(f"[long] arm {k}: black top ends at {s_cut:.2f} from the first visible bone; cut in {cname}")
    s_a, s_b = s_cut + s_a, s_cut + s_b
    Ls = s_b - s_a

    # --- B. path at rest: back from the cut along the arm's own line, through the nexus, into the
    # torso, down through the seat and into the ground.
    x0 = N.x
    d_hj = (Hc - chead).length
    L_behind = args.extension + ccum
    pts = [Hc, Hc - a_c * 0.08, N,
           Vector((x0 * 0.6, 0.18, N.z - 0.10)),
           Vector((x0 * 0.3, 0.13, -0.45)),
           Vector((0.0, 0.12, -0.70)),
           Vector((0.0, 0.12, -0.95)),
           Vector((0.0, 0.12, -1.40)),
           Vector((0.0, 0.12, -3.00))]
    raw = catmull_path(pts)
    # Relax the path so no bend is tighter than the tube is wide (tight bends fold the tube's rings).
    def min_bend(points):
        worst, where = float("inf"), None
        for i in range(2, len(points) - 2):
            a_, b_, c_ = points[i - 2], points[i], points[i + 2]
            ab, bc = (b_ - a_), (c_ - b_)
            ang = ab.angle(bc, 0.0)
            if ang > 1e-4:
                r_ = ((ab.length + bc.length) * 0.5) / ang
                if r_ < worst:
                    worst, where = r_, i
        return worst, where
    def resample(points, step=0.01):
        acc = [0.0]
        for a_, b_ in zip(points, points[1:]):
            acc.append(acc[-1] + (b_ - a_).length)
        out, d, i = [], 0.0, 0
        while d <= acc[-1]:
            while i < len(acc) - 2 and acc[i + 1] < d:
                i += 1
            t = (d - acc[i]) / max(1e-12, acc[i + 1] - acc[i])
            out.append(points[i].lerp(points[i + 1], t))
            d += step
        out.append(points[-1].copy())
        return out
    raw = resample(raw)
    t0 = (raw[1] - raw[0]).normalized()
    it = 0
    mb, mi = min_bend(raw)
    while mb < args.min_bend and it < 60000:
        for _ in range(200):
            # Curvature (biharmonic) smoothing: evens out the bending while the first two and last two
            # points stay put, so the path still leaves the cut along the arm with no corner.
            sm = raw[:2]
            for i in range(2, len(raw) - 2):
                b4 = raw[i - 2] - raw[i - 1] * 4 + raw[i] * 6 - raw[i + 1] * 4 + raw[i + 2]
                sm.append(raw[i] - b4 * 0.06)
            sm += raw[-2:]
            raw = sm
        it += 200
        mb, mi = min_bend(raw)
    print(f"[long] tightest bend radius on the path: {mb:.3f} at point {mi} of {len(raw)} ({tuple(round(x, 2) for x in raw[mi])})")
    # The path now starts at the cut itself and curves from there; the cut bone's head is projected
    # onto it to find where the extension bones end.
    path = Path3(raw, normal0)
    best = min(range(len(path.p)), key=lambda i: (path.p[i] - chead).length)
    d_hj = path.s[best]

    # --- C. new mesh: original arm cut cleanly at its first visible bone, plus one continuous tube.
    # The tube's surface is the arm's own upper section, sampled as a radius map around the axis of the
    # straightened arm, blended so it repeats with no seam, and slowly twisted so the bumps do not line
    # up. UVs come from the arm surface each tube face was sampled from, so the atlas carries over.
    from mathutils.geometry import barycentric_transform
    sme = mesh.data
    s_tri = BVHTree.FromPolygons(straight, [tuple(pp.vertices) for pp in sme.polygons])
    uvl = sme.uv_layers.active.data if sme.uv_layers.active else None

    def ray(s, phi):
        o = H1 + a1 * s
        dvec = ex1 * math.cos(phi) + ez1 * math.sin(phi)
        loc, _, fi, dist = s_tri.ray_cast(o, dvec, 0.5)
        if loc is None:
            return None
        return dist, fi, loc

    # The tube starts as an exact copy of the arm's cross-section at the cut and runs on as a mirror of
    # the arm beyond the cut, so shape and texture continue across the join. Each tile ends by fading
    # back to the cut's cross-section, so the next tile starts on it again.
    s_end = s_cut
    blend_len = 0.06
    tile = min(Ls, s_cut - 0.02)
    twist_per_tile = math.radians(20.0)
    ring_step = None  # set from the tube length below
    join_len = 0.16

    def twist_raw(U):
        x = U / tile
        return twist_per_tile * x + 0.9 * math.sin(2 * math.pi * 0.37 * x) + 0.6 * math.sin(2 * math.pi * 0.23 * x + 1.0)

    def twist_at(U):
        e = min(1.0, U / 0.25)
        return (twist_raw(U) - twist_raw(0.0)) * e * e * (3 - 2 * e)

    def norm_ray(sv, phi):
        """Ray hit with its radius scaled so the section's mean radius is the target width."""
        h = ray(sv, phi)
        if h is None:
            return None
        m = mean_r(sv)
        return (h[0] * (R_target / m if m > 0 else 1.0), h[1], h[2])

    def sample(U, phi):
        """Radius and source at tube distance U and angle phi."""
        u = U % tile
        tw = phi - twist_at(U)
        a = norm_ray(s_cut - u, tw)
        r = a[0] if a else R_target
        if u > tile - blend_len:
            x = (u - (tile - blend_len)) / blend_len
            w = x * x * (3 - 2 * x)
            m = norm_ray(s_cut + (tile - u), tw)
            if m:
                r = r * (1 - w) + m[0] * w
        return r, a

    to_local = mesh.matrix_world.inverted()
    bm = bmesh.new()
    bm.from_mesh(mesh.data)
    deform = bm.verts.layers.deform.verify()
    jl = bm.faces.layers.int.new("join")
    uv = bm.loops.layers.uv.active
    root_idx = next(vg.index for vg in mesh.vertex_groups if vg.name == root_name)
    # Cut: slice the arm with the plane at the cut while it is straightened (where everything before
    # the cut lies cleanly on one side), then put every vertex back at its rest position. Vertices the
    # slice creates get their rest position, UVs and weights interpolated along the edge they split.
    rest_l = bm.verts.layers.float_vector.new("rest")
    bm.verts.ensure_lookup_table()
    for v in bm.verts:
        v[rest_l] = v.co.copy()
        v.co = to_local @ straight[v.index]
    co_l = to_local @ (H1 + a1 * s_cut)
    no_l = (to_local.to_3x3() @ a1).normalized()
    bmesh.ops.bisect_plane(bm, geom=list(bm.verts) + list(bm.edges) + list(bm.faces), dist=1e-6,
                           plane_co=co_l, plane_no=no_l, clear_inner=True)
    on_plane = {v for v in bm.verts if abs((v.co - co_l).dot(no_l)) < 1e-5}
    bnd = [e for e in bm.edges if e.is_boundary and all(v in on_plane for v in e.verts)]
    for v in bm.verts:
        v.co = v[rest_l]
    removed = len(mesh.data.vertices) - len(bm.verts)
    adj = {}
    for e in bnd:
        for v in e.verts:
            adj.setdefault(v, []).append(e)
    loops, seen = [], set()
    for e0 in bnd:
        if e0 in seen:
            continue
        loop, e, v = [], e0, e0.verts[0]
        while e is not None and e not in seen:
            seen.add(e)
            loop.append(v)
            v = e.other_vert(v)
            e = next((x for x in adj.get(v, []) if x not in seen), None)
        loops.append(loop)
    arm_loop = max(loops, key=len) if loops else []
    print(f"[long] cut edge: {len(loops)} loop(s), using the longest ({len(arm_loop)} verts)")
    cut_edges = [e for e in bnd if all(v in set(arm_loop) for v in e.verts)]
    tube_len = d_hj + L_behind

    # The tube's first ring IS the arm's cut edge (same vertices), walked in order around the axis.
    # Later rings ease from the edge's angular spacing to even spacing, so the join is plain quads.
    def ang_frame(v):
        q = to_local.inverted() @ v.co - Hc
        pos, t, n = path.at(0.0)
        X, Y = n, -t
        Z = X.cross(Y).normalized()
        return math.atan2(q.dot(Z), q.dot(X))
    loop = list(arm_loop)
    raw_a = [ang_frame(v) for v in loop]
    turn = sum(math.atan2(math.sin(raw_a[(i + 1) % len(loop)] - raw_a[i]), math.cos(raw_a[(i + 1) % len(loop)] - raw_a[i]))
               for i in range(len(loop)))
    if turn < 0:
        loop.reverse()
        raw_a.reverse()
    start = min(range(len(loop)), key=lambda i: raw_a[i] % (2 * math.pi))
    loop = loop[start:] + loop[:start]
    raw_a = raw_a[start:] + raw_a[:start]
    alpha = [raw_a[0]]
    for i in range(1, len(loop)):
        d = math.atan2(math.sin(raw_a[i] - raw_a[i - 1]), math.cos(raw_a[i] - raw_a[i - 1]))
        alpha.append(alpha[-1] + max(d, 1e-3))
    # Every arm gets the same tube topology: SEGS points around, rings every ring_step. The arm's own
    # cut edge (M points) is joined to the first uniform ring by one band of triangles.
    M = len(loop)
    segs = args.segs
    join_blend = 0.15
    alpha_c = alpha + [alpha[0] + 2 * math.pi]
    loop_w = [to_local.inverted() @ v.co for v in loop]

    def loop_point(phi):
        """Point on the arm's cut edge at angle phi (interpolated along the edge)."""
        x = alpha[0] + ((phi - alpha[0]) % (2 * math.pi))
        for i in range(M):
            if alpha_c[i] <= x <= alpha_c[i + 1]:
                t = (x - alpha_c[i]) / max(1e-9, alpha_c[i + 1] - alpha_c[i])
                return loop_w[i].lerp(loop_w[(i + 1) % M], t)
        return loop_w[0]

    phis = [alpha[0] + 2 * math.pi * j / segs for j in range(segs)]
    edge_pts = [loop_point(ph) for ph in phis]
    off = [-(ep - Hc).dot(a_c) for ep in edge_pts]

    def u_at(U, j):
        t = min(1.0, U / join_blend)
        t = t * t * (3 - 2 * t)
        return max(0.0, U + off[j] * (1 - t))

    n_rings = args.rings + 1
    ring_step = tube_len / args.rings
    rings, ext_verts, vsrc = [], [], {}
    Us = [min(tube_len, i * ring_step) for i in range(1, n_rings)]
    grid = [[sample(u_at(U, j), phis[j]) for j in range(segs)] for U in Us]
    R = [[g[0] for g in row] for row in grid]
    fixed = 0
    for _ in range(2):
        out_ = [row[:] for row in R]
        for i in range(len(Us)):
            for j in range(segs):
                nb = sorted(R[ii][(j + dj) % segs] for ii in range(max(0, i - 1), min(len(Us), i + 2)) for dj in (-1, 0, 1))
                med = nb[len(nb) // 2]
                if abs(R[i][j] - med) > 0.15 * med:
                    out_[i][j] = med
                    fixed += 1
        R = out_
    print(f"[long] tube: {segs} points around, {args.rings} rings every {ring_step:.4f}; cut edge {M} points; replaced {fixed} outlier samples")
    for i, U in enumerate(Us):
        ring = []
        for j in range(segs):
            Uj = u_at(U, j)
            pos, t, n = path.at(Uj)
            X, Y = n, -t
            Z = X.cross(Y).normalized()
            tube_p = pos + (X * math.cos(phis[j]) + Z * math.sin(phis[j])) * R[i][j]
            if U < join_blend:
                w = U / join_blend
                w = w * w * (3 - 2 * w)
                tube_p = (edge_pts[j] - a_c * U).lerp(tube_p, w)
            v = bm.verts.new(to_local @ tube_p)
            ring.append(v)
            ext_verts.append((v, Uj))
            vsrc[v] = grid[i][j][1]
        rings.append(ring)
    tube_faces = []
    # Join band: walk the cut edge (M) and the first ring (segs) together by angle.
    T0 = rings[0]
    t_ang = phis + [phis[0] + 2 * math.pi]
    A_c, T_c = loop + [loop[0]], T0 + [T0[0]]
    i = j = 0
    join_faces = []
    while i < M or j < segs:
        if j >= segs or (i < M and alpha_c[i + 1] <= t_ang[j + 1]):
            tri = [A_c[i], A_c[i + 1], T_c[j]]
            i += 1
        else:
            tri = [A_c[i], T_c[j + 1], T_c[j]]
            j += 1
        if len(set(tri)) == 3:
            try:
                join_faces.append(bm.faces.new(tri))
            except ValueError:
                pass
    for i in range(len(rings) - 1):
        for j in range(segs):
            a, b = rings[i][j], rings[i][(j + 1) % segs]
            c, d = rings[i + 1][(j + 1) % segs], rings[i + 1][j]
            tube_faces.append(bm.faces.new([a, d, c, b]))
    cap = bm.faces.new(list(reversed(rings[-1])))
    tube_faces = join_faces + tube_faces
    for f in tube_faces + [cap]:
        f.material_index = 0
        f.smooth = True
    ext_mat = bpy.data.materials.new(f"bodhi_arm_{k}_ext")
    mesh.data.materials.append(ext_mat)
    ext_mi = len(mesh.data.materials) - 1
    vU = {}
    for v, Uv in ext_verts:
        vU[v] = Uv

    def tube_uv(v):
        """Tile UV of a tube or join vertex: u around the arm (with the twist), v along it, in tiles."""
        p_ = to_local.inverted() @ v.co
        U = vU.get(v, max(0.0, -(p_ - Hc).dot(a_c)))
        pos, t, n = path.at(U)
        X, Y = n, -t
        Z = X.cross(Y).normalized()
        q = p_ - pos
        phi = math.atan2(q.dot(Z), q.dot(X))
        tw = phi - twist_at(U)
        return (tw / (2 * math.pi)) % 1.0, U / tile

    def set_face_uv(f):
        f.material_index = ext_mi
        if not uv:
            return
        raw = [tube_uv(lo.vert) for lo in f.loops]
        u0 = raw[0][0]
        for lo, (uu, vv) in zip(f.loops, raw):
            uu += round(u0 - uu)
            lo[uv].uv = (uu, vv)

    for f in tube_faces:
        set_face_uv(f)
    cap.material_index = ext_mi
    bridged = True
    for f in join_faces:
        f[jl] = 1
    zone = []
    # Point the tube's faces outward. The tube is built with one winding, so decide by majority and
    # flip every face together (a per-face test can misjudge faces at bends).
    votes = 0
    for f in tube_faces:
        c = to_local.inverted() @ f.calc_center_median()
        U = sum(vU.get(v, 0.0) for v in f.verts) / len(f.verts)
        pos, t, n = path.at(U)
        out = c - pos
        out -= t * out.dot(t)
        votes += 1 if (to_local.inverted().to_3x3() @ f.normal).dot(out) < 0.0 else -1
    if votes > 0:
        for f in tube_faces + [cap]:
            f.normal_flip()
        print(f"[long] turned the tube outward ({votes} net votes)")
    print(f"[long] cut ring {len(cut_edges)} edges; bridged {bridged}; smoothed {len(zone)} join verts")
    copies = n_rings

    # --- D. rig: remove the root taper bone, add the extension chain along the path.
    n_bones = args.bones
    seg = L_behind / n_bones
    gone = [root_name] + [c[0] for c in rest_chain[:cj]]
    names = [f"E{i:02d}" for i in range(n_bones)]  # E00 deepest
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = rig.data.edit_bones
    inv = mw.inverted()
    for nm_ in gone:
        eb.remove(eb[nm_])
    prev = None
    for i, nm in enumerate(names):
        d_head = d_hj + L_behind - i * seg
        d_tail = d_head - seg
        hp, ht, hn = path.at(d_head)
        tp, _, _ = path.at(d_tail)
        e = eb.new(nm)
        e.head = inv @ hp
        e.tail = inv @ tp
        e.align_roll(inv.to_3x3() @ hn)
        if prev is not None:
            e.parent = prev
            e.use_connect = True
        prev = e
    eb[cname].parent = prev
    eb[cname].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")

    # --- E. weights. Extension verts: by path distance, blended between bone centres.
    # Original verts: the removed root bone's share goes to the last extension bone.
    groups = {}
    for nm in names:
        vg = mesh.vertex_groups.get(nm) or mesh.vertex_groups.new(name=nm)
        groups[nm] = vg.index
    # Bone centres along the tube, as path distance d: extension bones, then the arm bones before the cut.
    marks = [(d_hj + L_behind - (i + 0.5) * seg, groups[nm]) for i, nm in enumerate(names)]
    cgi = next(vg.index for vg in mesh.vertex_groups if vg.name == cname)
    marks.append((d_hj - clen * 0.5, cgi))
    gone_idx = {vg.index for vg in mesh.vertex_groups if vg.name in gone}
    marks.sort(key=lambda m: -m[0])
    for v in bm.verts:
        dv = v[deform]
        for gidx in [g for g in dv.keys() if g in gone_idx]:
            w = dv[gidx]
            del dv[gidx]
            dv[groups[names[-1]]] = dv.get(groups[names[-1]], 0.0) + w
    for v, d in ext_verts:
        dv = v[deform]
        for key in list(dv.keys()):
            del dv[key]
        if d >= marks[0][0]:
            dv[marks[0][1]] = 1.0
        elif d <= marks[-1][0]:
            dv[marks[-1][1]] = 1.0
        else:
            for (dh, gh), (dl, gl) in zip(marks, marks[1:]):
                if dl <= d <= dh:
                    t = (d - dl) / max(1e-9, dh - dl)
                    dv[gh] = dv.get(gh, 0.0) + t
                    dv[gl] = dv.get(gl, 0.0) + 1.0 - t
                    break
    # Join: the tube's first rings take the weights of the arm's cut ring beside them, fading to their
    # own over the join length, so the tube and the arm bend together and the join never opens.
    ring_verts = list({v for e in cut_edges for v in e.verts if v.is_valid})
    if ring_verts:
        def ang(v):
            p_ = to_local.inverted() @ v.co - Hc
            q = p_ - a_c * p_.dot(a_c)
            pos, t, n = path.at(0.0)
            X, Y = n, -t
            Z = X.cross(Y).normalized()
            return math.atan2(q.dot(Z), q.dot(X))
        ring_ang = [(ang(v), dict(v[deform].items())) for v in ring_verts]
        for v, d in ext_verts:
            if d >= join_len:
                continue
            a = ang(v)
            near_w = min(ring_ang, key=lambda ra: abs(math.atan2(math.sin(ra[0] - a), math.cos(ra[0] - a))))[1]
            t = d / join_len
            t = t * t * (3 - 2 * t)
            own = dict(v[deform].items())
            dv = v[deform]
            for key in list(dv.keys()):
                del dv[key]
            for key in set(own) | set(near_w):
                w = (1 - t) * near_w.get(key, 0.0) + t * own.get(key, 0.0)
                if w > 1e-4:
                    dv[key] = w
    # The arm and tube are one closed surface now: make every face point outward consistently.
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.verts.index_update()
    ext_idx = [(v.index, d) for v, d in ext_verts]
    bm.to_mesh(mesh.data)
    bm.free()
    # The imported arm carries custom normals; the tube does not. Clear them so the whole arm is shaded
    # from one smooth set of normals (otherwise the join shows as a hard crease in the lighting).
    for name in ("custom_normal", "rest"):
        a_ = mesh.data.attributes.get(name)
        if a_ is not None:
            mesh.data.attributes.remove(a_)
    for poly in mesh.data.polygons:
        poly.use_smooth = True
    mesh.data.update()
    # Distance along the arm's path, measured back from the cut (0 at the cut, negative toward the hand).
    # A vertex is visible only while arm_s < nexus_limit: the path distance of the nexus, plus however far
    # the arm has been fed out. This hides the arm until it leaves the nexus, whatever covers it.
    arm_s = mesh.data.attributes.get("arm_s") or mesh.data.attributes.new("arm_s", "FLOAT", "POINT")
    vals = [-0.01] * len(mesh.data.vertices)
    for vi, d in ext_idx:
        vals[vi] = d
    arm_s.data.foreach_set("value", vals)
    i_n = min(range(len(path.p)), key=lambda i: (path.p[i] - N).length)
    nexus_d = path.s[i_n]
    rig["nexus_limit"] = nexus_d
    print(f"[long] nexus sits {nexus_d:.3f} along the path from the cut; {sum(1 for v in vals if v >= nexus_d)} verts hidden at rest")
    for nm_ in gone:
        vg = mesh.vertex_groups.get(nm_)
        if vg:
            mesh.vertex_groups.remove(vg)

    # --- F. context body and the hidden check.
    with bpy.data.libraries.load(str(args.figure), link=False) as (sf, df):
        df.objects = ["bodhi_body"]
    body = df.objects[0]
    ctx = bpy.data.collections.new("context")
    bpy.context.scene.collection.children.link(ctx)
    ctx.objects.link(body)
    BV = [body.matrix_world @ v.co for v in body.data.vertices]
    tree = BVHTree.FromPolygons(BV, [tuple(p.vertices) for p in body.data.polygons])
    ground = min(v.z for v in BV)

    def inside(p):
        votes = 0
        for d in (Vector((0, 0, 1)), Vector((1, 0, 0)), Vector((0, -1, 0))):
            n, o = 0, p.copy()
            for _ in range(64):
                r = tree.ray_cast(o, d)
                if r[0] is None:
                    break
                n += 1
                o = r[0] + d * 1e-5
            votes += n % 2
        return votes >= 2

    mwm = mesh.matrix_world
    shown = 0
    shown_near = 0
    for vi, d in ext_idx:
        p = mwm @ mesh.data.vertices[vi].co
        if p.z < ground or inside(p):
            continue
        shown += 1
        if d < s_cut + (N - H1).length + 0.03:
            shown_near += 1
    print(f"[long] arm {k}: removed {removed} root-taper verts; tube of {copies} rings x {segs} from a {Ls:.2f} section; "
          f"{n_bones} extension bones of {seg:.3f}; path {path.length:.2f}")
    print(f"[long] extension verts outside the body and above ground at rest: {shown} of {len(ext_idx)} "
          f"({shown_near} of them between the arm and the nexus)")


    # --- G. bake the extension tile: the arm's own upper section, as colour and normal, made seamless.
    bake_tile(args, k, straight, (src_polys, src_uv), H1, a1, ex1, ez1, s_end, tile, blend_len, ext_mat)

    for m_ in mesh.data.materials:
        if m_ is not None:
            add_nexus_mask(m_, rig)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(args.out))
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps({
        "arm": k, "cut_at": s_cut, "cut_bone": cname, "removed_root_verts": removed, "copies": copies, "section": [s_a, s_b],
        "extension": args.extension, "extension_bones": names, "bone_len": seg,
        "nexus": list(N), "first_visible_bone": cname, "removed_bones": gone, "first_visible_head": list(H1),
        "path_points": [list(p) for p in pts], "visible_extension_verts_at_rest": shown,
        "ground_z": ground, "nexus_limit": nexus_d,
    }, indent=2), encoding="utf-8")
    print(f"[long] wrote {args.out}")


if __name__ == "__main__":
    main()
