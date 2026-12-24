"""Draws the pen-stroke textures in textures/hatch/. Needs numpy and cairocffi (not Blender).

Each PNG tiles, and stores a threshold: how dark a spot must be before ink appears there (black = first,
white = never). So one greyscale texture holds every density of a style, and the shader only compares:
    ink = smoothstep(texel - soft, texel + soft, darkness)
"""

from __future__ import annotations

import math
import random
from pathlib import Path

import cairocffi as cairo

SIZE = 1024
OUT = Path(__file__).resolve().parent.parent / "textures" / "hatch"


class Sheet:
    """Collects strokes, then paints the ones that appear last first, so earlier ones stay on top."""

    def __init__(self, seed: int) -> None:
        self.rng = random.Random(seed)
        self.jobs: list[tuple[float, list, float]] = []

    def stroke(self, x, y, angle, length, width, level, bend=0.0, taper=(0.5, 1.0), swell=0.5) -> None:
        """A pen stroke centred on x, y (0 to 1). It appears at darkness `level` and thickens after."""
        for k in range(4):  # wider copies that appear as it gets darker
            grow = k / 3
            lv = level + (1.0 - level) * 0.85 * grow
            self.jobs.append((lv, self.outline(x, y, angle, length, bend, taper), width * (0.55 + (0.45 + swell) * grow)))

    def outline(self, x, y, angle, length, bend, taper) -> list:
        pts, n = [], 14
        ca, sa = math.cos(angle), math.sin(angle)
        for i in range(n + 1):
            t = i / n
            along = (t - 0.5) * length
            off = bend * length * (4 * t * (1 - t) - 0.5)
            head = min(1.0, t / max(taper[0], 1e-3)) if taper[0] else 1.0
            tail = min(1.0, (1 - t) / max(taper[1], 1e-3)) if taper[1] else 1.0
            pts.append((x + ca * along - sa * off, y + sa * along + ca * off, max(0.04, min(head, tail) ** 0.7)))
        return pts

    def save(self, name: str) -> None:
        surface = cairo.ImageSurface(cairo.FORMAT_RGB24, SIZE, SIZE)
        c = cairo.Context(surface)
        c.set_source_rgb(1, 1, 1)
        c.paint()
        c.scale(SIZE, SIZE)
        for level, pts, width in sorted(self.jobs, key=lambda j: -j[0]):
            c.set_source_rgb(level, level, level)
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            for ox in (-1, 0, 1):
                for oy in (-1, 0, 1):
                    if max(xs) + ox < -0.05 or min(xs) + ox > 1.05 or max(ys) + oy < -0.05 or min(ys) + oy > 1.05:
                        continue
                    left, right = [], []
                    for i, (px, py, w) in enumerate(pts):
                        a, b = pts[max(i - 1, 0)], pts[min(i + 1, len(pts) - 1)]
                        dx, dy = b[0] - a[0], b[1] - a[1]
                        m = math.hypot(dx, dy) or 1.0
                        nx, ny = -dy / m * w * width / 2, dx / m * w * width / 2
                        left.append((px + nx + ox, py + ny + oy))
                        right.append((px - nx + ox, py - ny + oy))
                    c.move_to(*left[0])
                    for p in left[1:] + right[::-1]:
                        c.line_to(*p)
                    c.close_path()
                    c.fill()
        OUT.mkdir(parents=True, exist_ok=True)
        surface.write_to_png(str(OUT / f"{name}.png"))
        print(name, len(self.jobs))


def family(s: Sheet, steps: tuple[int, int], levels: tuple[float, float], width: float, wobble=0.12, length=0.55, taper=(0.15, 0.5), bend=0.02) -> None:
    """Parallel lines at a tileable slope: `steps` is how many lines cross the tile's x and y edges."""
    a, b = steps
    count = math.hypot(a, b)
    angle = math.atan2(-a, b) if b else math.pi / 2
    nx, ny = a / count, b / count
    gap = 1.0 / count
    rng = s.rng
    lines = max(abs(a), abs(b))
    per = max(1, round(count / lines / length * 1.15))
    dx, dy = math.cos(angle), math.sin(angle)
    span = count / lines  # length of one line across the tile
    for i in range(lines):
        base = (i / lines, 0.0) if abs(a) >= abs(b) else (0.0, i / lines)
        order = (i * 7 % lines) / lines
        start = rng.random()
        for k in range(per):
            t = (k + start + rng.uniform(-0.1, 0.1)) / per * span
            o = rng.gauss(0, wobble) * gap
            lv = levels[0] + (levels[1] - levels[0]) * min(1.0, max(0.0, order * 0.8 + rng.random() * 0.2))
            s.stroke(base[0] + dx * t + nx * o, base[1] + dy * t + ny * o, angle + rng.gauss(0, 0.012), length * rng.uniform(0.9, 1.25),
                     width * rng.uniform(0.8, 1.2), lv, rng.gauss(0, bend), taper)


def cross_fine() -> None:
    s = Sheet(1)
    family(s, (14, 9), (0.05, 0.4), 0.0075, length=0.75)
    family(s, (6, 16), (0.35, 0.65), 0.0075, length=0.75)
    family(s, (17, -3), (0.6, 0.9), 0.0075, length=0.75)
    s.save("1_fine_cross")


def parallel() -> None:
    s = Sheet(2)
    family(s, (20, 0), (0.05, 0.75), 0.019, length=0.85, taper=(0.08, 0.95), bend=0.008, wobble=0.1)
    s.save("2_parallel_tapered")


def diagonal() -> None:
    s = Sheet(3)
    family(s, (20, 7), (0.05, 0.5), 0.013, length=0.6, taper=(0.1, 0.7))
    family(s, (15, 15), (0.45, 0.85), 0.009, length=0.6, taper=(0.1, 0.7))
    s.save("3_diagonal_cross")


def grid() -> None:
    s = Sheet(4)
    family(s, (11, 2), (0.05, 0.4), 0.021, length=0.7, taper=(0.15, 0.6), wobble=0.16)
    family(s, (-3, 11), (0.3, 0.75), 0.018, length=0.7, taper=(0.15, 0.6), wobble=0.16)
    s.save("4_bold_grid")


def scatter(s: Sheet, n: int, rng: random.Random):
    """Evenly spread points, ordered so that every prefix is spread out too."""
    pts: list[tuple[float, float]] = []
    for _ in range(n):
        best, far = (0.0, 0.0), -1.0
        for _ in range(12):
            p = (rng.random(), rng.random())
            d = min((min(abs(p[0] - q[0]), 1 - abs(p[0] - q[0])) ** 2 + min(abs(p[1] - q[1]), 1 - abs(p[1] - q[1])) ** 2 for q in pts), default=1.0)
            if d > far:
                best, far = p, d
        pts.append(best)
    return pts


def scribble() -> None:
    s = Sheet(5)
    pts = scatter(s, 1100, s.rng)
    for i, (x, y) in enumerate(pts):
        s.stroke(x, y, s.rng.gauss(-0.5, 0.7), s.rng.uniform(0.014, 0.036), s.rng.uniform(0.010, 0.016), 0.04 + 0.86 * i / len(pts), s.rng.gauss(0, 0.2), (0.3, 0.5))
    s.save("5_scribble_stipple")


def short() -> None:
    s = Sheet(6)
    pts = scatter(s, 620, s.rng)
    for i, (x, y) in enumerate(pts):
        s.stroke(x, y, math.pi / 2 + s.rng.gauss(0, 0.11), s.rng.uniform(0.08, 0.15), s.rng.uniform(0.010, 0.015), 0.04 + 0.86 * i / len(pts), s.rng.gauss(0, 0.05), (0.6, 0.6))
    s.save("6_short_strokes")


def weave() -> None:
    s = Sheet(7)
    rng = s.rng
    cells = 6
    for cx in range(cells):
        for cy in range(cells):
            angle = (math.pi / 2 if (cx + cy) % 2 else 0.0) + rng.uniform(-0.55, 0.55)
            x, y = (cx + 0.5 + rng.uniform(-0.12, 0.12)) / cells, (cy + 0.5 + rng.uniform(-0.12, 0.12)) / cells
            patch = rng.uniform(0.0, 0.25)
            n = 7
            for k in range(n):
                o = (k - (n - 1) / 2) / n * 1.2 / cells
                lv = 0.05 + patch + 0.6 * ((k * 3) % n) / n
                s.stroke(x - math.sin(angle) * o, y + math.cos(angle) * o, angle + rng.gauss(0, 0.03), 1.2 / cells * rng.uniform(0.85, 1.1), 0.0115, lv, rng.gauss(0, 0.02), (0.12, 0.2))
    s.save("7_basketweave")


def contour() -> None:
    s = Sheet(8)
    family(s, (0, 18), (0.05, 0.7), 0.021, length=0.5, taper=(0.35, 0.65), bend=0.02, wobble=0.12)
    family(s, (13, 13), (0.7, 0.95), 0.008, length=0.35, taper=(0.3, 0.6))
    s.save("8_contour")


def rain() -> None:
    s = Sheet(9)
    rng = s.rng
    lines = 26
    for i in range(lines):
        y = rng.random()
        end = y + 1.0
        while y < end - 0.03:
            n = min(rng.choice((0.02, 0.04, 0.08, 0.15, 0.24)), end - y)
            s.stroke((i + 0.5) / lines + rng.gauss(0, 0.003), y + n / 2, math.pi / 2 + rng.gauss(0, 0.01), n, rng.uniform(0.009, 0.015), rng.uniform(0.05, 0.85), 0.0, (0.12, 0.25))
            y += n + rng.uniform(0.012, 0.035)
    s.save("9_broken_rain")


if __name__ == "__main__":
    for draw in (cross_fine, parallel, diagonal, grid, scribble, short, weave, contour, rain):
        draw()
