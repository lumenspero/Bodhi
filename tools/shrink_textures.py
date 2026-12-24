"""Re-encodes the images inside a GLB as WebP, optionally scaled down. Geometry and clips are untouched.

    python tools/shrink_textures.py --in <full.glb> --out <light.glb> [--max-size 2048] [--quality 90]

Needs Pillow. Always start from the original file, never from an earlier result. Shipped models
(the full-size sources were not kept):
    branch_player      --max-size 2048
    pawn_1, 2, 3       --max-size 1024
"""

from __future__ import annotations

import argparse
import io
import json
import struct
from pathlib import Path
from typing import Any

from PIL import Image

WEBP = "EXT_texture_webp"


def read_glb(path: Path) -> tuple[dict[str, Any], bytes]:
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError(f"{path}: not a GLB")
    length = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20 : 20 + length]), data[28 + length :]


def write_glb(path: Path, doc: dict[str, Any], views: list[bytes]) -> None:
    body = bytearray()
    for view, data in zip(doc["bufferViews"], views, strict=True):
        view["byteOffset"] = len(body)
        view["byteLength"] = len(data)
        body += data + b"\0" * (-len(data) % 4)
    doc["buffers"][0]["byteLength"] = len(body)
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    header = struct.pack("<4sIIII", b"glTF", 2, 28 + len(text) + len(body), len(text), 0x4E4F534A)
    path.write_bytes(header + text + struct.pack("<II", len(body), 0x004E4942) + bytes(body))


def encode(data: bytes, max_size: int, quality: int) -> tuple[bytes, str]:
    image = Image.open(io.BytesIO(data))
    before = image.size
    if max(before) > max_size:
        scale = max_size / max(before)
        image = image.resize((round(before[0] * scale), round(before[1] * scale)), Image.Resampling.BOX)
    out = io.BytesIO()
    image.save(out, "WEBP", quality=quality, method=6)
    sizes = f"{before[0]}x{before[1]} -> {image.size[0]}x{image.size[1]}"
    return out.getvalue(), f"{sizes}, {len(data) / 1e6:.2f} -> {out.tell() / 1e6:.2f} MB"


def main() -> None:
    parser = argparse.ArgumentParser(description="Re-encode the images in a GLB as WebP.")
    parser.add_argument("--in", dest="source", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--max-size", type=int, default=2048)
    parser.add_argument("--quality", type=int, default=90)
    args = parser.parse_args()
    if args.source.resolve() == args.out.resolve():
        parser.error("--in and --out must differ")

    doc, body = read_glb(args.source)
    if len(doc["buffers"]) != 1:
        raise ValueError("expected one buffer")
    views = [
        body[v.get("byteOffset", 0) : v.get("byteOffset", 0) + v["byteLength"]]
        for v in doc["bufferViews"]
    ]
    for image in doc["images"]:
        data, note = encode(views[image["bufferView"]], args.max_size, args.quality)
        views[image["bufferView"]] = data
        image["mimeType"] = "image/webp"
        print(f"  {image.get('name', 'image')}: {note}")
    for texture in doc["textures"]:
        if "source" in texture:
            texture.setdefault("extensions", {})[WEBP] = {"source": texture.pop("source")}
    for key in ("extensionsUsed", "extensionsRequired"):
        doc[key] = sorted({*doc.get(key, []), WEBP})
    write_glb(args.out, doc, views)
    print(f"{args.out}: {args.source.stat().st_size / 1e6:.2f} -> {args.out.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
