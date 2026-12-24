/**
 * Hand capsules for Bodhi's arms (M3.3): the live version of the Blender hand check
 * (tools/blender/combine_idle_check.py). Each hand bone (palm and 15 finger bones) is a capsule along
 * the bone, with a radius measured from its vertices at export. Two hands touch when any pair of their
 * capsules overlaps. Pure maths on plain vectors, so it can be unit tested without a scene.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** One capsule: segment a-b with a radius. */
export interface Capsule {
  a: Vec3;
  b: Vec3;
  radius: number;
}

/** Collision bands, as in the Blender check: red overlaps, amber is closer than the margin. */
export type Band = 'green' | 'amber' | 'red';

export function bandOf(gap: number, margin: number): Band {
  if (gap < 0) return 'red';
  return gap < margin ? 'amber' : 'green';
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Shortest distance between segments p1-q1 and p2-q2 (Ericson, Real-Time Collision Detection 5.1.9). */
export function segmentDistance(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  const eps = 1e-12;
  let s: number;
  let t: number;
  if (a <= eps && e <= eps) {
    s = 0;
    t = 0;
  } else if (a <= eps) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = dot(d1, r);
    if (e <= eps) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > eps ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  const dx = p1.x + d1.x * s - (p2.x + d2.x * t);
  const dy = p1.y + d1.y * s - (p2.y + d2.y * t);
  const dz = p1.z + d1.z * s - (p2.z + d2.z * t);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Surface gap between two capsules (negative when they overlap). */
export function capsuleGap(c1: Capsule, c2: Capsule): number {
  return segmentDistance(c1.a, c1.b, c2.a, c2.b) - c1.radius - c2.radius;
}

export interface HandGap {
  gap: number;
  /** Indices of the closest capsules in each hand. */
  i: number;
  j: number;
}

/**
 * What `handGap` needs to know about a set of capsules: a sphere around them all, and per capsule its
 * middle and reach (half its length plus its radius), four numbers each: x, y, z, reach.
 */
interface HandBounds {
  x: number;
  y: number;
  z: number;
  r: number;
  spheres: Float64Array;
}

/**
 * Capsules whose bounds are kept between gap checks. Whoever moves the capsules must clear `bounds`
 * (BodhiArmRig.updateCapsules does). A plain array has no `bounds`, so it is measured every time.
 */
export type CapsuleList = Capsule[] & { bounds?: HandBounds | undefined };

function measure(h: readonly Capsule[]): HandBounds {
  const spheres = new Float64Array(h.length * 4);
  let x = 0;
  let y = 0;
  let z = 0;
  h.forEach((c, i) => {
    x += c.a.x + c.b.x;
    y += c.a.y + c.b.y;
    z += c.a.z + c.b.z;
    const dx = c.b.x - c.a.x;
    const dy = c.b.y - c.a.y;
    const dz = c.b.z - c.a.z;
    spheres[i * 4] = (c.a.x + c.b.x) / 2;
    spheres[i * 4 + 1] = (c.a.y + c.b.y) / 2;
    spheres[i * 4 + 2] = (c.a.z + c.b.z) / 2;
    spheres[i * 4 + 3] = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2 + c.radius;
  });
  const n = h.length * 2;
  if (n === 0) return { x: 0, y: 0, z: 0, r: 0, spheres };
  x /= n;
  y /= n;
  z /= n;
  let r = 0;
  for (const c of h) {
    for (const p of [c.a, c.b]) {
      const dx = p.x - x;
      const dy = p.y - y;
      const dz = p.z - z;
      r = Math.max(r, Math.sqrt(dx * dx + dy * dy + dz * dz) + c.radius);
    }
  }
  return { x, y, z, r, spheres };
}

function boundsOf(h: readonly Capsule[] | CapsuleList): HandBounds {
  if (!('bounds' in h)) return measure(h);
  h.bounds ??= measure(h);
  return h.bounds;
}

/** Hands whose bounding spheres are further apart than this skip the capsule-by-capsule check. */
export const FAR_HANDS = 0.25;
/** Rounding slack when skipping a capsule pair, so a skip never changes the result. */
const SKIP_SLACK = 1e-9;

/**
 * Closest gap between two hands. Hands far apart (bounding spheres more than FAR_HANDS apart) return
 * the sphere gap, a lower bound on the true gap, without testing every capsule pair.
 */
export function handGap(h1: readonly Capsule[], h2: readonly Capsule[]): HandGap {
  const b1 = boundsOf(h1);
  const b2 = boundsOf(h2);
  const cx = b1.x - b2.x;
  const cy = b1.y - b2.y;
  const cz = b1.z - b2.z;
  const sphereGap = Math.sqrt(cx * cx + cy * cy + cz * cz) - b1.r - b2.r;
  if (sphereGap > FAR_HANDS) return { gap: sphereGap, i: -1, j: -1 };
  const s1 = b1.spheres;
  const s2 = b2.spheres;
  const best: HandGap = { gap: Infinity, i: -1, j: -1 };
  for (let i = 0; i < h1.length; i++) {
    const c1 = h1[i];
    if (!c1) continue;
    const x = s1[i * 4] ?? 0;
    const y = s1[i * 4 + 1] ?? 0;
    const z = s1[i * 4 + 2] ?? 0;
    const reach = s1[i * 4 + 3] ?? 0;
    for (let j = 0; j < h2.length; j++) {
      const c2 = h2[j];
      if (!c2) continue;
      // Skip a pair whose spheres are already further apart than the best gap: it cannot be closer.
      const dx = x - (s2[j * 4] ?? 0);
      const dy = y - (s2[j * 4 + 1] ?? 0);
      const dz = z - (s2[j * 4 + 2] ?? 0);
      const need = best.gap + reach + (s2[j * 4 + 3] ?? 0) + SKIP_SLACK;
      if (need > 0 && dx * dx + dy * dy + dz * dz > need * need) continue;
      const g = capsuleGap(c1, c2);
      if (g < best.gap) {
        best.gap = g;
        best.i = i;
        best.j = j;
      }
    }
  }
  return best;
}
