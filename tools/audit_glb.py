"""Audit a GLB file: counts, world bounds, materials, textures, rig and budget checks.

Standard library only (Python 3.10+). Reads the JSON chunk; never decodes vertex buffers.

Usage:
    python tools/audit_glb.py <file.glb> [--json <out.json>] [--budget-tris N] [--max-mib 25]
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

GLB_MAGIC = 0x46546C67  # "glTF"
JSON_CHUNK = 0x4E4F534A
MIB = 1024 * 1024


@dataclass
class PrimitiveStat:
    mesh: str
    index: int
    vertices: int
    triangles: int
    material: int | None
    attributes: list[str]


@dataclass
class Report:
    file: str
    file_mib: float
    generator: str
    gltf_version: str
    extensions_used: list[str]
    nodes: int
    meshes: int
    primitives: list[PrimitiveStat] = field(default_factory=list)
    total_vertices: int = 0
    total_triangles: int = 0
    bounds_min: list[float] = field(default_factory=list)
    bounds_max: list[float] = field(default_factory=list)
    bounds_size: list[float] = field(default_factory=list)
    materials: int = 0
    textures: int = 0
    images: list[dict[str, Any]] = field(default_factory=list)
    skins: int = 0
    animations: int = 0
    warnings: list[str] = field(default_factory=list)


def read_glb_json(path: Path) -> dict[str, Any]:
    with path.open("rb") as fh:
        magic, version, _length = struct.unpack("<III", fh.read(12))
        if magic != GLB_MAGIC or version != 2:
            raise ValueError(f"{path} is not a glTF 2.0 binary (GLB)")
        chunk_len, chunk_type = struct.unpack("<II", fh.read(8))
        if chunk_type != JSON_CHUNK:
            raise ValueError("first GLB chunk is not JSON")
        return json.loads(fh.read(chunk_len))


def node_matrix(node: dict[str, Any]) -> list[list[float]]:
    """Return a 4x4 row-major local matrix for a glTF node (matrix or TRS)."""
    if "matrix" in node:
        m = node["matrix"]  # column-major
        return [[m[c * 4 + r] for c in range(4)] for r in range(4)]
    t = node.get("translation", [0.0, 0.0, 0.0])
    r = node.get("rotation", [0.0, 0.0, 0.0, 1.0])
    s = node.get("scale", [1.0, 1.0, 1.0])
    x, y, z, w = r
    rot = [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]
    return [
        [rot[0][0] * s[0], rot[0][1] * s[1], rot[0][2] * s[2], t[0]],
        [rot[1][0] * s[0], rot[1][1] * s[1], rot[1][2] * s[2], t[1]],
        [rot[2][0] * s[0], rot[2][1] * s[1], rot[2][2] * s[2], t[2]],
        [0.0, 0.0, 0.0, 1.0],
    ]


def matmul(a: list[list[float]], b: list[list[float]]) -> list[list[float]]:
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def transform_point(m: list[list[float]], p: tuple[float, float, float]) -> tuple[float, float, float]:
    x, y, z = p
    return (
        m[0][0] * x + m[0][1] * y + m[0][2] * z + m[0][3],
        m[1][0] * x + m[1][1] * y + m[1][2] * z + m[1][3],
        m[2][0] * x + m[2][1] * y + m[2][2] * z + m[2][3],
    )


def world_bounds(gltf: dict[str, Any]) -> tuple[list[float], list[float]]:
    """Accumulate AABB of every mesh primitive POSITION accessor in world space."""
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    accessors = gltf.get("accessors", [])
    nodes = gltf.get("nodes", [])

    def visit(index: int, parent: list[list[float]]) -> None:
        node = nodes[index]
        world = matmul(parent, node_matrix(node))
        if "mesh" in node:
            for prim in gltf["meshes"][node["mesh"]]["primitives"]:
                pos = accessors[prim["attributes"]["POSITION"]]
                mn, mx = pos["min"], pos["max"]
                corners = [
                    (x, y, z) for x in (mn[0], mx[0]) for y in (mn[1], mx[1]) for z in (mn[2], mx[2])
                ]
                for c in corners:
                    p = transform_point(world, c)
                    for i in range(3):
                        lo[i] = min(lo[i], p[i])
                        hi[i] = max(hi[i], p[i])
        for child in node.get("children", []):
            visit(child, world)

    identity = [[1.0, 0, 0, 0], [0, 1.0, 0, 0], [0, 0, 1.0, 0], [0, 0, 0, 1.0]]
    scene_index = gltf.get("scene", 0)
    for root in gltf["scenes"][scene_index]["nodes"]:
        visit(root, identity)
    return lo, hi


def audit(path: Path, budget_tris: int | None, max_mib: float) -> Report:
    gltf = read_glb_json(path)
    size_mib = path.stat().st_size / MIB
    rep = Report(
        file=str(path),
        file_mib=round(size_mib, 2),
        generator=gltf.get("asset", {}).get("generator", "unknown"),
        gltf_version=gltf.get("asset", {}).get("version", "unknown"),
        extensions_used=gltf.get("extensionsUsed", []),
        nodes=len(gltf.get("nodes", [])),
        meshes=len(gltf.get("meshes", [])),
        materials=len(gltf.get("materials", [])),
        textures=len(gltf.get("textures", [])),
        skins=len(gltf.get("skins", [])),
        animations=len(gltf.get("animations", [])),
    )

    accessors = gltf.get("accessors", [])
    for mi, mesh in enumerate(gltf.get("meshes", [])):
        name = mesh.get("name", f"mesh_{mi}")
        for pi, prim in enumerate(mesh.get("primitives", [])):
            verts = accessors[prim["attributes"]["POSITION"]]["count"]
            tris = accessors[prim["indices"]]["count"] // 3 if "indices" in prim else verts // 3
            rep.primitives.append(
                PrimitiveStat(
                    mesh=name,
                    index=pi,
                    vertices=verts,
                    triangles=tris,
                    material=prim.get("material"),
                    attributes=sorted(prim["attributes"].keys()),
                )
            )
            rep.total_vertices += verts
            rep.total_triangles += tris

    lo, hi = world_bounds(gltf)
    rep.bounds_min = [round(v, 4) for v in lo]
    rep.bounds_max = [round(v, 4) for v in hi]
    rep.bounds_size = [round(hi[i] - lo[i], 4) for i in range(3)]

    bufferviews = gltf.get("bufferViews", [])
    for ii, img in enumerate(gltf.get("images", [])):
        entry: dict[str, Any] = {"index": ii, "mimeType": img.get("mimeType", img.get("uri", "?"))}
        if "bufferView" in img:
            entry["bytes"] = bufferviews[img["bufferView"]]["byteLength"]
        rep.images.append(entry)

    # Budget and sanity checks (see implementation_plan.md §5.4 and §3 hosting)
    if rep.skins == 0 and rep.animations == 0:
        rep.warnings.append("no skeleton and no animations: rigging is required before arm/player motion")
    if budget_tris is not None and rep.total_triangles > budget_tris:
        rep.warnings.append(f"triangles {rep.total_triangles:,} exceed budget {budget_tris:,}")
    if size_mib > max_mib:
        rep.warnings.append(f"file {size_mib:.1f} MiB exceeds {max_mib} MiB (Cloudflare Pages per-file limit)")
    if len(rep.primitives) == 1 and rep.nodes <= 2:
        rep.warnings.append("single merged mesh: arms must be separated before rigging (M0.3)")
    return rep


def print_report(rep: Report) -> None:
    print(f"File:        {rep.file}")
    print(f"Size:        {rep.file_mib} MiB  (generator: {rep.generator}, glTF {rep.gltf_version})")
    print(f"Extensions:  {', '.join(rep.extensions_used) or 'none'}")
    print(f"Nodes/Meshes/Primitives: {rep.nodes} / {rep.meshes} / {len(rep.primitives)}")
    print(f"Vertices:    {rep.total_vertices:,}")
    print(f"Triangles:   {rep.total_triangles:,}")
    print(f"Bounds min:  {rep.bounds_min}")
    print(f"Bounds max:  {rep.bounds_max}")
    print(f"Size (xyz):  {rep.bounds_size}")
    print(f"Materials/Textures/Images: {rep.materials} / {rep.textures} / {len(rep.images)}")
    for img in rep.images:
        print(f"  image {img['index']}: {img['mimeType']} {img.get('bytes', 0) / MIB:.2f} MiB")
    print(f"Skins/Animations: {rep.skins} / {rep.animations}")
    for w in rep.warnings:
        print(f"WARN: {w}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("glb", type=Path)
    parser.add_argument("--json", type=Path, help="write the report as JSON to this path")
    parser.add_argument("--budget-tris", type=int, default=None, help="triangle budget to check")
    parser.add_argument("--max-mib", type=float, default=25.0, help="per-file size limit in MiB")
    args = parser.parse_args(argv)

    rep = audit(args.glb, args.budget_tris, args.max_mib)
    print_report(rep)
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        payload = asdict(rep)
        payload["primitives"] = [asdict(p) for p in rep.primitives]
        args.json.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        print(f"JSON:        {args.json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
