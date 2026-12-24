import math

import pytest

from rig_math import (
    Segment,
    centreline_joints,
    dijkstra,
    find_tips,
    finger_joints,
    path_to,
    circular_kmeans,
    direction_kmeans,
    smooth_joints,
    distance_weights,
    normalise,
    point_segment_distance,
    principal_axis,
)


def test_principal_axis_finds_the_long_direction():
    pts = [(t, 0.01 * math.sin(t * 9), 0.0) for t in [i / 50 for i in range(-50, 51)]]
    centre, axis = principal_axis(pts)
    assert abs(axis[0]) > 0.999
    assert max(abs(c) for c in centre) < 0.05


def test_centreline_follows_a_bend():
    # An arc: the joints should curve with the points, not sit on a straight line.
    pts = []
    for i in range(200):
        a = (i / 199) * math.pi / 2
        pts.append((math.cos(a), math.sin(a), 0.0))
    joints = centreline_joints(pts, origin=(1.0, 0.0, 0.0), axis=(-1.0, 0.0, 0.0), bones=4)
    assert len(joints) == 5
    mid = joints[2]
    assert mid[1] > 0.5  # the arc bulges up in the middle, a straight chain would sit at y ~ 0.5


def test_centreline_rejects_flat_input():
    with pytest.raises(ValueError):
        centreline_joints([(0.0, 0.0, 0.0), (0.0, 0.0, 0.0)], (0, 0, 0), (1, 0, 0), 3)


def test_circular_kmeans_recovers_five_fingers():
    centres = [0.3, 1.2, 2.1, 3.4, 4.6]
    angles = []
    for c in centres:
        angles.extend([c - 0.05, c, c + 0.05])
    found = circular_kmeans(angles, 5)
    for want, got in zip(centres, found):
        assert abs(want - got) < 0.05


def test_circular_kmeans_handles_wraparound():
    angles = [6.2, 6.25, 0.05, 0.1]
    found = circular_kmeans(angles, 2)
    assert min(min(f, 2 * math.pi - f) for f in found) < 0.15


def test_point_segment_distance_clamps_to_the_ends():
    assert point_segment_distance((2, 0, 0), (0, 0, 0), (1, 0, 0)) == pytest.approx(1.0)
    assert point_segment_distance((0.5, 0.3, 0), (0, 0, 0), (1, 0, 0)) == pytest.approx(0.3)


def test_distance_weights_sum_to_one_and_favour_the_near_bone():
    segs = [Segment("a", (0, 0, 0), (1, 0, 0)), Segment("b", (0, 1, 0), (1, 1, 0))]
    w = distance_weights((0.5, 0.1, 0), segs, nearest=2)
    assert sum(w.values()) == pytest.approx(1.0)
    assert w["a"] > w["b"]


def test_normalise_rejects_zero():
    with pytest.raises(ValueError):
        normalise((0.0, 0.0, 0.0))


def test_direction_kmeans_splits_a_fan_of_fingers():
    angles = [0.2, 0.25, 0.3, 0.7, 0.75, 1.2, 1.25, 1.7, 1.75, 2.2, 2.25]
    dirs = [(math.cos(a), math.sin(a), 0.0) for a in angles]
    centres, groups = direction_kmeans(dirs, 5)
    assert sorted(len(g) for g in groups) == [2, 2, 2, 2, 3]
    for g in groups:
        assert len(g) > 0


def test_smooth_joints_keeps_ends_and_reduces_zigzag():
    zig = [(0.0, 0.0, 0.0), (1.0, 1.0, 0.0), (2.0, -1.0, 0.0), (3.0, 1.0, 0.0), (4.0, 0.0, 0.0)]
    out = smooth_joints(zig, passes=2)
    assert out[0] == zig[0] and out[-1] == zig[-1]
    assert max(abs(p[1]) for p in out[1:-1]) < max(abs(p[1]) for p in zig[1:-1])


def _hand_graph():
    # A palm vertex 0 with five straight fingers of 6 vertices each, fanned in the xy plane.
    pos = [(0.0, 0.0, 0.0)]
    adj = [[]]
    for f in range(5):
        a = (f - 2) * 0.4
        prev = 0
        for k in range(1, 7):
            idx = len(pos)
            pos.append((k * math.cos(a), k * math.sin(a), 0.0))
            adj.append([])
            w = math.dist(pos[prev], pos[idx])
            adj[prev].append((idx, w))
            adj[idx].append((prev, w))
            prev = idx
    return pos, adj


def test_tips_and_finger_joints_on_a_five_finger_hand():
    pos, adj = _hand_graph()
    dist, prev = dijkstra(adj, 0, set(range(len(pos))))
    tips = find_tips(dist, adj, pos, list(range(len(pos))), 5, 1.0)
    assert len(tips) == 5
    path = path_to(prev, tips[0])
    owners = [i for i in path]
    joints = finger_joints(pos, dist, path, owners, [0.3, 0.6, 0.8])
    assert len(joints) == 4
    assert joints[-1] == pos[tips[0]]
    # joints march outward, so each is farther from the palm than the last
    d = [math.dist(j, pos[0]) for j in joints]
    assert d == sorted(d)
