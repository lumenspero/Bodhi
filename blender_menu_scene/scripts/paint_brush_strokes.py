"""Paints starter textures for the Paint System scene: brush strokes laid over each model in 3D.

Used by build_paint_system.py. Needs numpy, scipy, numba and Pillow besides Blender's Python module (bpy).
Each stroke is a flat ribbon on the surface that takes the colour under its middle, in the way a
painter blocks in big shapes and then refines them; working in 3D keeps strokes whole across UV seams.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from numba import njit
from PIL import Image
from scipy.ndimage import distance_transform_edt
from scipy.spatial import cKDTree

KEY = np.array((0.29, -0.57, 0.77))  # towards the key light (Blender axes)
KEY /= np.linalg.norm(KEY)


def to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


@njit(cache=False)
def _raster(px, pos, nrm, P, N, hit):
    h, w = hit.shape
    for t in range(len(px)):
        ax, ay, bx, by, cx, cy = px[t, 0, 0], px[t, 0, 1], px[t, 1, 0], px[t, 1, 1], px[t, 2, 0], px[t, 2, 1]
        det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
        if abs(det) < 1e-9:
            continue
        for y in range(max(int(np.floor(min(ay, by, cy))), 0), min(int(np.ceil(max(ay, by, cy))), h - 1) + 1):
            for x in range(max(int(np.floor(min(ax, bx, cx))), 0), min(int(np.ceil(max(ax, bx, cx))), w - 1) + 1):
                l1 = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det
                l2 = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det
                l0 = 1.0 - l1 - l2
                if l0 > -0.02 and l1 > -0.02 and l2 > -0.02:
                    for k in range(3):
                        P[y, x, k] = l0 * pos[t, 0, k] + l1 * pos[t, 1, k] + l2 * pos[t, 2, k]
                        N[y, x, k] = l0 * nrm[t, 0, k] + l1 * nrm[t, 1, k] + l2 * nrm[t, 2, k]
                    hit[y, x] = True


def raster(uv, pos, nrm, size):
    """Per texel: covered or not, position and normal. uv is (T, 3, 2); pos and nrm are (T, 3, 3)."""
    w, h = size
    P, N = np.zeros((h, w, 3), np.float32), np.zeros((h, w, 3), np.float32)
    hit = np.zeros((h, w), np.bool_)
    _raster((uv * (w, h) - 0.5).astype(np.float64), pos.astype(np.float64), nrm.astype(np.float64), P, N, hit)
    N /= np.maximum(np.linalg.norm(N, axis=2, keepdims=True), 1e-6)
    return hit, P, N


@njit(cache=False)
def _step(a, b, x):
    t = min(max((x - a) / (b - a), 0.0), 1.0)
    return t * t * (3.0 - 2.0 * t)


@njit(cache=False)
def _stroke(P, N, colour, alpha, first, order, low, dims, cell, c, n, d, s, length, width, paint, opacity, bend, start, end, load):
    """Lays one ribbon of paint over the texels near its centre `c`."""
    r = 0.55 * np.sqrt(length * length + width * width)
    lanes = len(start)
    lo = np.empty(3, np.int64)
    hi = np.empty(3, np.int64)
    for k in range(3):
        lo[k] = max(int((c[k] - r - low[k]) / cell), 0)
        hi[k] = min(int((c[k] + r - low[k]) / cell), dims[k] - 1)
    for i in range(lo[0], hi[0] + 1):
        for j in range(lo[1], hi[1] + 1):
            for k in range(lo[2], hi[2] + 1):
                box = (i * dims[1] + j) * dims[2] + k
                for q in range(first[box], first[box + 1]):
                    p = order[q]
                    x, y, z = P[p, 0] - c[0], P[p, 1] - c[1], P[p, 2] - c[2]
                    a = (x * d[0] + y * d[1] + z * d[2]) / length + 0.5
                    if a < 0.0 or a > 1.05:
                        continue
                    b = (x * s[0] + y * s[1] + z * s[2]) / width + bend * (a - 0.5) ** 2
                    if abs(b) > 0.5 or abs(x * n[0] + y * n[1] + z * n[2]) > 0.6 * width + 0.05:
                        continue
                    if N[p, 0] * n[0] + N[p, 1] * n[1] + N[p, 2] * n[2] < 0.35:
                        continue
                    lane = min(max((b + 0.5) * (lanes - 1), 0.0), lanes - 1.001)
                    m = int(lane)
                    f = lane - m
                    st = start[m] * (1 - f) + start[m + 1] * f
                    en = end[m] * (1 - f) + end[m + 1] * f
                    ld = load[m] * (1 - f) + load[m + 1] * f
                    cover = _step(st - 0.02, st + 0.02, a) * (1 - _step(en - 0.05, en + 0.02, a)) * (1 - _step(0.42, 0.5, abs(b)))
                    dry = 0.35 * _step(0.5, 1.0, a) if ld < 0 else 0.0
                    cover *= opacity * min(max(1.0 + 0.16 * ld - dry, 0.0), 1.0)
                    if cover < 0.003:
                        continue
                    was = alpha[p]
                    out = cover + was * (1 - cover)
                    for t in range(3):
                        colour[p, t] = (paint[t] * (1 + 0.07 * ld) * cover + colour[p, t] * was * (1 - cover)) / out
                    alpha[p] = out


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Surface:
    """The texels in 3D, sorted into boxes so a stroke finds its neighbours fast."""

    def __init__(self, P, N, along, cell: float) -> None:
        self.P, self.N, self.along, self.cell = P, N, along, cell
        self.low = P.min(0).astype(np.float64)
        at = ((P - self.low) / cell).astype(np.int64)
        self.dims = at.max(0) + 1
        box = (at[:, 0] * self.dims[1] + at[:, 1]) * self.dims[2] + at[:, 2]
        self.order = np.argsort(box, kind="stable")
        self.first = np.concatenate(([0], np.cumsum(np.bincount(box, minlength=int(self.dims.prod())))))


class Canvas:
    def __init__(self, surface: Surface, seed: int) -> None:
        self.on, self.rng = surface, np.random.default_rng(seed)
        self.colour, self.alpha = np.zeros_like(surface.P), np.zeros(len(surface.P), np.float32)

    def stroke(self, i, length, width, colour, opacity, swing) -> None:
        on, rng, n = self.on, self.rng, self.on.N[i].astype(np.float64)
        d = on.along[i] - n * (on.along[i] @ n)
        if d @ d < 1e-6:
            d = np.cross(n, (0.3, 0.8, 0.5))
        d = d / np.linalg.norm(d)
        s, turn = np.cross(n, d), rng.normal(0, swing)
        d, s = d * np.cos(turn) + s * np.sin(turn), s * np.cos(turn) - d * np.sin(turn)
        # Bristles: each lane starts and lifts at its own point, and carries its own bit of colour.
        lanes = 15
        _stroke(on.P, on.N, self.colour, self.alpha, on.first, on.order, on.low, on.dims, on.cell, on.P[i].astype(np.float64), n, d, s,
                float(length), float(width), np.asarray(colour, np.float64), float(opacity), rng.uniform(-0.35, 0.35),
                rng.uniform(0.0, 0.09, lanes), 1 - rng.gamma(2.0, 0.055, lanes), rng.normal(0, 1, lanes))

    def jitter(self, c, amount):
        value = np.exp(self.rng.normal(0, amount))
        return np.clip(c * value * np.exp(self.rng.normal(0, amount * 0.35, 3)), 0, 1)


def paint(P, N, albedo, along, area, scale=1.0, seed=0, swing=0.35):
    """Returns the brush-stroke colour, and the shadow and light layers with their alpha."""
    tree = cKDTree(P[::4])
    under_brush = albedo[::4]
    surface = Surface(P, N, along, 0.12 * scale)
    pick = np.random.default_rng(seed)
    base = Canvas(surface, seed)
    for length, width, cover, opacity, refine in ((0.95, 0.30, 3.2, 1.0, 0.0), (0.55, 0.15, 2.2, 0.95, 0.35), (0.28, 0.07, 1.6, 0.9, 0.8)):
        length, width = length * scale, width * scale
        count = int(area / (length * width) * cover) + 8
        for i in pick.integers(0, len(P), count):
            near = tree.query(P[i], 16, distance_upper_bound=width)[1]
            c = under_brush[near[near < len(under_brush)]].mean(0) if (near < len(under_brush)).any() else albedo[i]
            # Later passes only touch places the paint so far gets wrong.
            wrong = np.abs(np.sqrt(np.maximum(c, 0)) - np.sqrt(np.maximum(base.colour[i], 0))).mean()
            if refine and wrong < 0.045 * refine and pick.random() < 0.75:
                continue
            base.stroke(i, length * pick.uniform(0.7, 1.2), width * pick.uniform(0.75, 1.2), base.jitter(c, 0.17), opacity, swing)
    bare = base.alpha < 0.98
    base.colour[bare] = base.colour[bare] * base.alpha[bare, None] + albedo[bare] * (1 - base.alpha[bare, None])

    facing = N @ KEY
    layers = []
    for lit in (False, True):
        c = Canvas(surface, seed + 5 + lit)
        want = smooth(0.15, -0.45, facing) if not lit else smooth(0.62, 0.95, facing)
        length, width = (0.45, 0.13) if not lit else (0.34, 0.06)
        length, width = length * scale, width * scale
        for i in pick.integers(0, len(P), int(area / (length * width) * (1.6 if not lit else 0.9)) + 8):
            if pick.random() > want[i]:
                continue
            under = base.colour[i]
            if lit:
                colour = np.clip(under * np.array((2.0, 1.85, 1.6)) + np.array((0.010, 0.008, 0.005)), 0, 1)
            else:
                colour = under * np.array((0.30, 0.30, 0.42)) + np.array((0.002, 0.003, 0.010))
            c.stroke(i, length * pick.uniform(0.6, 1.2), width * pick.uniform(0.7, 1.2), c.jitter(colour, 0.08), 0.62 if not lit else 0.7, swing)
        layers.append((c.colour, c.alpha))
    return base.colour, layers


def save(path: Path, hit, colour, alpha=None) -> None:
    """Writes a PNG (v up), spreading colour a little past the islands so seams stay hidden."""
    h, w = hit.shape
    img = np.zeros((h, w, 3), np.float32)
    img[hit] = colour
    a = np.zeros((h, w), np.float32)
    a[hit] = 1.0 if alpha is None else alpha
    dist, (iy, ix) = distance_transform_edt(~hit, return_indices=True)
    img, a = img[iy, ix], a[iy, ix] * (dist < 12)
    if alpha is None:
        a[:] = 1.0
    out = np.dstack((to_srgb(img), a))
    path.parent.mkdir(parents=True, exist_ok=True)
    data = (out * 255 + 0.5).astype(np.uint8)[::-1]
    Image.fromarray(data if alpha is not None else data[..., :3]).save(path)
