import { segmentDistance } from '../actors/hand-capsules';

/**
 * Where an arrow's path this step meets a target: `t` (0 to 1 along the path) and how to apply the
 * hit. Several kinds of target are probed and only the nearest is applied.
 */
export interface ArrowHit {
  t: number;
  apply: () => void;
}

/** A point in 3D (structurally compatible with THREE.Vector3). */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Where a segment from `a` to `b` first meets a solid sphere, as a share 0 to 1 of the way along,
 * or null if it misses. A segment that starts inside the sphere hits at 0.
 */
export function segmentSphereHit(a: Vec3, b: Vec3, centre: Vec3, radius: number): number | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const fx = a.x - centre.x;
  const fy = a.y - centre.y;
  const fz = a.z - centre.z;
  const c = fx * fx + fy * fy + fz * fz - radius * radius;
  if (c <= 0) return 0;
  const aa = dx * dx + dy * dy + dz * dz;
  if (aa < 1e-12) return null;
  const bb = 2 * (fx * dx + fy * dy + fz * dz);
  const disc = bb * bb - 4 * aa * c;
  if (disc < 0) return null;
  const t = (-bb - Math.sqrt(disc)) / (2 * aa);
  return t >= 0 && t <= 1 ? t : null;
}

/**
 * Where a segment from `a` to `b` first comes within `radius` of the line from `p` to `q`, as a share
 * 0 to 1 of the way along, or null if it does not.
 */
export function segmentCapsuleHit(
  a: Vec3,
  b: Vec3,
  p: Vec3,
  q: Vec3,
  radius: number,
): number | null {
  // Walk forward by the distance still to go: it can never step past the surface.
  const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  if (segmentDistance(a, b, p, q) > radius) return null;
  let t = 0;
  for (let i = 0; i < 64; i++) {
    const at = {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
    };
    const gap = segmentDistance(at, at, p, q) - radius;
    if (gap <= 1e-4 || length === 0) return t;
    t = Math.min(1, t + gap / length);
  }
  return t;
}
