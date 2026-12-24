"""Pure geometry for the arm rig (M3.1). No bpy here, so pytest can check it outside Blender.

Used by rig_arms.py: centreline joints along an arm, finger direction clustering on the hand,
and distance-based skin weights (the fallback when Blender's automatic weights fail).
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass

Vec3 = tuple[float, float, float]


def sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def add(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def scale(a: Vec3, s: float) -> Vec3:
    return (a[0] * s, a[1] * s, a[2] * s)


def dot(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def length(a: Vec3) -> float:
    return math.sqrt(dot(a, a))


def normalise(a: Vec3) -> Vec3:
    n = length(a)
    if n < 1e-12:
        raise ValueError("cannot normalise a zero vector")
    return scale(a, 1.0 / n)


def mean(points: list[Vec3]) -> Vec3:
    if not points:
        raise ValueError("mean of no points")
    s = (0.0, 0.0, 0.0)
    for p in points:
        s = add(s, p)
    return scale(s, 1.0 / len(points))


def principal_axis(points: list[Vec3], iterations: int = 60) -> tuple[Vec3, Vec3]:
    """Centre and dominant direction of a point cloud, by power iteration on its covariance."""
    centre = mean(points)
    cov = [[0.0] * 3 for _ in range(3)]
    for p in points:
        d = sub(p, centre)
        for i in range(3):
            for j in range(3):
                cov[i][j] += d[i] * d[j]
    v: Vec3 = (1.0, 0.6, 0.3)
    for _ in range(iterations):
        w = (
            cov[0][0] * v[0] + cov[0][1] * v[1] + cov[0][2] * v[2],
            cov[1][0] * v[0] + cov[1][1] * v[1] + cov[1][2] * v[2],
            cov[2][0] * v[0] + cov[2][1] * v[1] + cov[2][2] * v[2],
        )
        v = normalise(w)
    return centre, v


def centreline_joints(points: list[Vec3], origin: Vec3, axis: Vec3, bones: int) -> list[Vec3]:
    """Joint positions along an arm: bones + 1 points from root to tip.

    Each joint is the centroid of the surface points in a slab around its position along the axis,
    so the chain follows the arm's bend instead of a straight line. Empty slabs fall back to the
    point on the axis.
    """
    if bones < 1:
        raise ValueError("need at least one bone")
    ts = [dot(sub(p, origin), axis) for p in points]
    t_min, t_max = min(ts), max(ts)
    span = t_max - t_min
    if span <= 0:
        raise ValueError("arm has no extent along its axis")
    step = span / bones
    half = step * 0.5
    joints: list[Vec3] = []
    for i in range(bones + 1):
        t = t_min + i * step
        slab = [p for p, pt in zip(points, ts) if abs(pt - t) <= half]
        if slab:
            joints.append(mean(slab))
        else:
            joints.append(add(origin, scale(axis, t)))
    return joints


def circular_kmeans(angles: list[float], k: int, iterations: int = 40) -> list[float]:
    """Cluster angles (radians) into k groups; returns the k cluster centres, sorted."""
    if k < 1 or len(angles) < k:
        raise ValueError("need at least k angles")
    two_pi = 2.0 * math.pi

    def gap(a: float, b: float) -> float:
        d = abs(a - b) % two_pi
        return min(d, two_pi - d)

    # Start from evenly spaced seeds around the circle.
    centres = [i * two_pi / k for i in range(k)]
    for _ in range(iterations):
        groups: list[list[float]] = [[] for _ in range(k)]
        for a in angles:
            nearest = min(range(k), key=lambda c: gap(a, centres[c]))
            groups[nearest].append(a)
        new_centres = []
        for c, group in enumerate(groups):
            if not group:
                new_centres.append(centres[c])
                continue
            x = sum(math.cos(a) for a in group)
            y = sum(math.sin(a) for a in group)
            new_centres.append(math.atan2(y, x) % two_pi)
        if all(gap(a, b) < 1e-9 for a, b in zip(centres, new_centres)):
            centres = new_centres
            break
        centres = new_centres
    return sorted(c % two_pi for c in centres)


def point_segment_distance(p: Vec3, a: Vec3, b: Vec3) -> float:
    ab = sub(b, a)
    denom = dot(ab, ab)
    if denom < 1e-12:
        return length(sub(p, a))
    t = max(0.0, min(1.0, dot(sub(p, a), ab) / denom))
    return length(sub(p, add(a, scale(ab, t))))


@dataclass(frozen=True)
class Segment:
    name: str
    head: Vec3
    tail: Vec3


def distance_weights(
    point: Vec3, segments: list[Segment], nearest: int = 4, power: float = 2.0
) -> dict[str, float]:
    """Skin weights for one vertex: the nearest bones, weighted by inverse distance, summing to 1."""
    if not segments:
        raise ValueError("no bones to weight to")
    scored = sorted(
        ((point_segment_distance(point, s.head, s.tail), s.name) for s in segments),
    )[:nearest]
    raw = [(1.0 / max(d, 1e-6) ** power, name) for d, name in scored]
    total = sum(w for w, _ in raw)
    return {name: w / total for w, name in raw}


def assign_directions(dirs: list[Vec3], centres: list[Vec3]) -> list[list[int]]:
    groups: list[list[int]] = [[] for _ in centres]
    for i, d in enumerate(dirs):
        best = max(range(len(centres)), key=lambda c: dot(d, centres[c]))
        groups[best].append(i)
    return groups


def direction_kmeans(dirs: list[Vec3], k: int, iterations: int = 40) -> tuple[list[Vec3], list[list[int]]]:
    """Cluster unit directions into k groups (cosine distance). Returns centres and index groups.

    Seeds are chosen farthest-point, so fingers that fan out in one plane still split apart.
    """
    if k < 1 or len(dirs) < k:
        raise ValueError("need at least k directions")
    seeds = [dirs[0]]
    while len(seeds) < k:
        seeds.append(max(dirs, key=lambda d: min(1.0 - dot(d, s) for s in seeds)))
    centres = [normalise(s) for s in seeds]
    for _ in range(iterations):
        groups = assign_directions(dirs, centres)
        new_centres = []
        for c, group in enumerate(groups):
            total = (0.0, 0.0, 0.0)
            for i in group:
                total = add(total, dirs[i])
            new_centres.append(normalise(total) if length(total) > 1e-9 else centres[c])
        converged = all(dot(a, b) > 1.0 - 1e-12 for a, b in zip(centres, new_centres))
        centres = new_centres
        if converged:
            break
    return centres, assign_directions(dirs, centres)


def smooth_joints(joints: list[Vec3], passes: int = 1) -> list[Vec3]:
    """Relax interior joints toward their neighbours. The end joints stay put."""
    out = list(joints)
    for _ in range(passes):
        nxt = list(out)
        for i in range(1, len(out) - 1):
            nxt[i] = scale(add(add(out[i - 1], scale(out[i], 2.0)), out[i + 1]), 0.25)
        out = nxt
    return out


def dijkstra(adj: list[list[tuple[int, float]]], source: int, allowed: set[int]):
    """Shortest surface distance from source over the allowed vertices. Returns (dist, prev)."""
    inf = float("inf")
    dist = [inf] * len(adj)
    prev = [-1] * len(adj)
    dist[source] = 0.0
    heap = [(0.0, source)]
    while heap:
        d, u = heapq.heappop(heap)
        if d > dist[u]:
            continue
        for v, w in adj[u]:
            if v not in allowed:
                continue
            nd = d + w
            if nd < dist[v]:
                dist[v] = nd
                prev[v] = u
                heapq.heappush(heap, (nd, v))
    return dist, prev


def find_tips(dist, adj, pos, candidates, k, min_sep):
    """Fingertips: surface-distance local maxima, farthest first, at least min_sep apart."""
    maxima = [
        i for i in candidates
        if dist[i] < float("inf") and all(dist[j] <= dist[i] for j, _ in adj[i] if dist[j] < float("inf"))
    ]
    maxima.sort(key=lambda i: -dist[i])
    tips: list[int] = []
    for i in maxima:
        if all(length(sub(pos[i], pos[t])) >= min_sep for t in tips):
            tips.append(i)
            if len(tips) == k:
                break
    return tips


def path_to(prev, target):
    out = []
    while target != -1:
        out.append(target)
        target = prev[target]
    return out[::-1]


def polyline_distance(p, pts):
    return min(point_segment_distance(p, pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def finger_joints(pos, dist, path, owners, fractions, band_frac=0.07):
    """Joint positions for one finger: at each fraction of the tip's surface distance, the centroid
    of the finger's own vertices in a thin band (so joints sit inside the finger, not on its skin).
    The last joint is the tip vertex itself."""
    tip = path[-1]
    total = dist[tip]
    out = []
    for f in fractions:
        target = f * total
        band = [i for i in owners if abs(dist[i] - target) <= band_frac * total]
        if band:
            out.append(mean([pos[i] for i in band]))
        else:
            out.append(pos[min(path, key=lambda i: abs(dist[i] - target))])
    out.append(pos[tip])
    return out
