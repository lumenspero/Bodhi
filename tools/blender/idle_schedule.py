"""Build the idle schedule: independent active windows per arm, over one loop (M3.2).

Each arm has its own timer. It alternates minimal gaps and active windows, and each window is either
'dynamic' (full range, half the speed of the earlier test) or 'mid' (smaller range, slower than the
earlier test, between dynamic and passive). Timers do not line up. The rule: two adjacent arms (neighbours
in ORDER) are never active at the same time, and an arm never overlaps itself. Non-adjacent arms may be
active together, at most three at once. A window that would break the rule slides later, or is dropped.
The result is deterministic for a given seed.

Run from the repo root:
    python tools/blender/idle_schedule.py --out assets/work/anim/idle_schedule.json
"""

import argparse
import json
import random
from pathlib import Path

ORDER = [4, 1, 2, 3, 0]  # left to right across the body
CLIPS = ("dynamic", "mid")


def adjacent(a: int, b: int) -> bool:
    return abs(ORDER.index(a) - ORDER.index(b)) == 1


def generate(seed, total, ranges, p_dynamic, gap_min, gap_max):
    """ranges maps clip name -> (min_len, max_len). Clashing windows slide later, or are dropped."""
    rng = random.Random(seed)
    requests = []
    for arm in ORDER:
        t = rng.randint(0, gap_max)
        while True:
            clip = "dynamic" if rng.random() < p_dynamic else "mid"
            lo, hi = ranges[clip]
            length = rng.randint(lo, hi)
            if t + length > total:
                break
            requests.append((t, length, arm, clip))
            t += length + rng.randint(gap_min, gap_max)
    accepted, dropped = [], 0
    for start, length, arm, clip in sorted(requests):
        while True:
            end = start + length
            if end > total:
                dropped += 1
                break
            clashes = [oend for ostart, oend, other, _ in accepted
                       if (other == arm or adjacent(arm, other)) and start < oend and ostart < end]
            if not clashes:
                accepted.append((start, end, arm, clip))
                break
            start = max(clashes) + rng.randint(0, gap_min)
    return accepted, dropped


def validate(segments, total) -> None:
    for s in segments:
        if s["clip"] not in CLIPS:
            raise SystemExit(f"[schedule] unknown clip {s['clip']!r}")
        if s["start"] < 0 or s["start"] + s["length"] > total:
            raise SystemExit(f"[schedule] segment {s} runs outside the loop")
    for a in segments:
        for b in segments:
            if a is not b and (a["arm"] == b["arm"] or adjacent(a["arm"], b["arm"])):
                if a["start"] < b["start"] + b["length"] and b["start"] < a["start"] + a["length"]:
                    raise SystemExit(f"[schedule] arms {a['arm']} and {b['arm']} overlap")


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--seed", type=int, default=7)
    p.add_argument("--total", type=int, default=2160, help="loop length in frames (90 s at 24 fps)")
    p.add_argument("--dyn-min", type=int, default=192)
    p.add_argument("--dyn-max", type=int, default=336)
    p.add_argument("--mid-min", type=int, default=144)
    p.add_argument("--mid-max", type=int, default=240)
    p.add_argument("--p-dynamic", type=float, default=0.5, help="chance a window is dynamic rather than mid")
    p.add_argument("--gap-min", type=int, default=60)
    p.add_argument("--gap-max", type=int, default=240)
    args = p.parse_args()

    ranges = {"dynamic": (args.dyn_min, args.dyn_max), "mid": (args.mid_min, args.mid_max)}
    accepted, dropped = generate(args.seed, args.total, ranges, args.p_dynamic, args.gap_min, args.gap_max)
    segments = [{"arm": arm, "start": start, "length": end - start, "clip": clip}
                for start, end, arm, clip in sorted(accepted, key=lambda x: (x[0], ORDER.index(x[2])))]
    validate(segments, args.total)

    per_arm = {arm: sum(1 for s in segments if s["arm"] == arm) for arm in ORDER}
    kinds = {c: sum(1 for s in segments if s["clip"] == c) for c in CLIPS}
    concurrent = [0] * args.total
    for s in segments:
        for f in range(s["start"], s["start"] + s["length"]):
            concurrent[f] += 1
    multi = sum(1 for c in concurrent if c >= 2)
    print(f"[schedule] seed {args.seed}, {args.total} frames, {len(segments)} windows kept, {dropped} dropped")
    print(f"[schedule] windows per arm {per_arm}; by clip {kinds}")
    print(f"[schedule] frames with two or more active arms: {multi} of {args.total} "
          f"({100.0 * multi / args.total:.0f}%); max at once {max(concurrent)}")

    schedule = {
        "order": ORDER,
        "seed": args.seed,
        "total_frames": args.total,
        "segments": segments,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(schedule, indent=2), encoding="utf-8")
    print(f"[schedule] wrote {args.out}")


if __name__ == "__main__":
    main()
