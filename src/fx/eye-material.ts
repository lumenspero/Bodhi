import * as THREE from 'three';
import {
  DISSOLVE_EYE_TAIL,
  DISSOLVE_FRAGMENT_HEAD,
  DISSOLVE_VERTEX_HEAD,
  createDissolveUniforms,
  dissolveVertexTail,
  type DissolveUniforms,
} from './dissolve';

/**
 * Bodhi's eyes, matched to the attached reference (the Eye of Sauron): a flaming iris of orange
 * and yellow fire, a hot lip around a black vertical slit pupil, and thin bright veins like
 * lightning. There is no edge darkening or rim; the flame runs right to the lid.
 *
 * The almond, flame and slit are drawn from the eye's facing normal, so they need no UVs and stay
 * correct on every eye mesh. Pulse, eyelid and hit flash are uniforms that M2.2 drives.
 */
export interface EyeOptions {
  /** Yellow-white of the hottest flame, the lip and the veins. */
  core: THREE.ColorRepresentation;
  /** Orange body of the flame. */
  iris: THREE.ColorRepresentation;
  /** Deep red-brown of the cooler flame at the edges. */
  rim: THREE.ColorRepresentation;
  pulse: number;
}

export const EYE_DEFAULTS: EyeOptions = {
  core: 0xffe08a,
  iris: 0xff7a1a,
  rim: 0x7a1204,
  pulse: 0.3,
};

export interface EyeUniforms extends DissolveUniforms {
  uTime: THREE.IUniform<number>;
  uCore: THREE.IUniform<THREE.Color>;
  uIris: THREE.IUniform<THREE.Color>;
  uRim: THREE.IUniform<THREE.Color>;
  uPulse: THREE.IUniform<number>;
  uOpen: THREE.IUniform<number>;
  uFlash: THREE.IUniform<number>;
  /** Where the pupil sits inside the iris, in eye coordinates (-1 to 1). Zero is the centre. */
  uLook: THREE.IUniform<THREE.Vector2>;
  /**
   * Orb shading (pawn eyes): 1 shades the eye as a ball, darker toward its silhouette, and
   * draws the pupil only on its front half. 0 (Bodhi's eyes) leaves the flat look unchanged.
   */
  uOrb: THREE.IUniform<number>;
}

const uniformsByMaterial = new WeakMap<THREE.Material, EyeUniforms>();

const VERTEX = /* glsl */ `
attribute vec2 eyeUv;
varying vec2 vEyeUv;
varying vec3 vOrbNormal;
varying float vOrbFront;
${DISSOLVE_VERTEX_HEAD}
void main() {
  vEyeUv = eyeUv;
  vOrbNormal = normalize(normalMatrix * normal);
  vOrbFront = normalize(position).z;
  ${dissolveVertexTail('position')}
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uCore;
uniform vec3 uIris;
uniform vec3 uRim;
uniform float uPulse;
uniform float uOpen;
uniform float uFlash;
uniform vec2 uLook;
uniform float uOrb;
varying vec2 vEyeUv;
varying vec3 vOrbNormal;
varying float vOrbFront;
${DISSOLVE_FRAGMENT_HEAD}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * valueNoise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  // Eye coordinates run from -1 to 1 across the flat eye mesh, set per eye in eyeCoordinates().
  vec2 p = vEyeUv;

  // Rounded almond: the mesh boundary. The flame runs right up to it, with no edge darkening.
  float almond = pow(abs(p.x), 2.2) + pow(abs(p.y), 2.2);
  if (almond > 1.0) discard;

  // Flame in polar form. Using cos and sin of the angle keeps the noise continuous all the way
  // round, so there is no seam. Flames roll outward over time.
  float r = length(p);
  float a = atan(p.y, p.x);
  vec2 ring = vec2(cos(a), sin(a));
  float t = uTime;
  float flame = fbm(vec2(ring.x * 2.2 + r * 2.5, ring.y * 2.2 - t * 0.5));
  float streak = valueNoise(vec2(ring.x * 9.0 + r * 4.0, ring.y * 9.0 - t * 0.9));
  float heat = clamp(flame * 0.9 + streak * 0.35 - r * 0.3, 0.0, 1.0);

  // Colour ramp: deep red at the cool outer flame, orange in the body, yellow-white at the hottest.
  vec3 col = mix(uRim, uIris, smoothstep(0.2, 0.55, heat));
  col = mix(col, uCore, smoothstep(0.6, 0.9, heat));

  // Thin bright veins, like the lightning across the reference eye.
  float veinNoise = valueNoise(vec2(ring.x * 5.0 + r * 3.0, ring.y * 5.0 - t * 1.5));
  float vein = 1.0 - abs(veinNoise * 2.0 - 1.0);
  col += uCore * pow(vein, 14.0) * 0.8;

  // Black vertical slit pupil with a hot lip around it. The pulse widens the slit a little.
  // The pupil tapers to points at top and bottom, like the reference's almond-shaped slit.
  // The pupil can slide across the iris (uLook) while the iris itself stays put. Off to a side it
  // is seen at an angle, so it is squeezed along the way it moved.
  vec2 pq = p - uLook;
  float lookLen = length(uLook);
  vec2 lookDir = lookLen > 1e-4 ? uLook / lookLen : vec2(0.0, 1.0);
  float squeeze = sqrt(max(0.35, 1.0 - lookLen * lookLen / 0.64));
  float along = dot(pq, lookDir);
  pq = pq - lookDir * along + lookDir * (along / squeeze);
  float maxWidth = 0.12 + 0.012 * uPulse * sin(t * 1.7);
  float taper = max(0.0, 1.0 - pow(abs(pq.y) * 1.05, 1.8));
  float halfWidth = maxWidth * taper;
  float pupil = smoothstep(halfWidth + 0.01, halfWidth - 0.005, abs(pq.x));
  float lipWidth = halfWidth + 0.06 * taper;
  float lip = smoothstep(lipWidth + 0.03, lipWidth, abs(pq.x)) * step(0.02, taper);
  // An orb shows its pupil on the front half only, so the back is flame alone.
  float front = mix(1.0, smoothstep(0.0, 0.15, vOrbFront), uOrb);
  pupil *= front;
  lip *= front;
  col = mix(col, uCore * 1.2, lip * (1.0 - pupil) * 0.7);
  col = mix(col, vec3(0.0), pupil);

  // Eyelid: the eye opens from the middle, so uOpen = 1.0 is fully open.
  // Eyelid: outside the lid is cut away, and a fully closed eye draws nothing, so the hood shows.
  float lid = 1.0 - smoothstep(uOpen - 0.05, uOpen + 0.05, abs(p.y));
  if (uOpen < 0.005 || lid <= 0.0) discard;
  col *= lid;

  // Brighter than 1.0 on purpose: the game's bloom carries the glow. Pulse adds a slow swell,
  // and a brief white-hot flash when hit.
  // Orb: darken toward the silhouette so the eye reads as a ball, not a disc.
  float facingCam = clamp(normalize(vOrbNormal).z, 0.0, 1.0);
  col *= mix(1.0, mix(0.3, 1.0, pow(facingCam, 0.6)), uOrb);

  float glow = 1.3 + uPulse * 0.35 * (0.5 + 0.5 * sin(t * 2.0));
  col = col * glow + vec3(1.0, 0.85, 0.6) * uFlash;

  ${DISSOLVE_EYE_TAIL}
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Creates the eye material. Each eye gets its own copy so pulse and flash can differ. */
export function createEyeMaterial(options: EyeOptions = EYE_DEFAULTS): THREE.ShaderMaterial {
  const uniforms: EyeUniforms = {
    ...createDissolveUniforms(),
    uTime: { value: 0 },
    uCore: { value: new THREE.Color(options.core) },
    uIris: { value: new THREE.Color(options.iris) },
    uRim: { value: new THREE.Color(options.rim) },
    uPulse: { value: options.pulse },
    uOpen: { value: 1 },
    uFlash: { value: 0 },
    uLook: { value: new THREE.Vector2() },
    uOrb: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
  });
  uniformsByMaterial.set(material, uniforms);
  return material;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/** The face eye is enlarged so it reads from the camera. */
const FACE_EYE_SCALE = 1.5;
/** How far from the palm eye to look for fingertips, in figure units. */
const HAND_RADIUS = 0.34;
/** Points closer than this to the palm eye are palm, not finger. */
const PALM_RADIUS = 0.06;
/** Fingertip candidates this close to the edge of the search radius are forearm. */
const EDGE_MARGIN = 0.025;
/** A tip pointing further back along the forearm than this (cosine) is forearm, not a finger. */
const MAX_BACKWARD = 0.65;
/** A fingertip is the farthest point from the palm within this neighbourhood. */
const TIP_NEIGHBOURHOOD = 0.05;

export interface MiddleFinger {
  /** Unit direction from the palm eye along the middle finger. */
  direction: THREE.Vector3;
  /** Centre of the middle finger, between knuckle and tip. */
  centre: THREE.Vector3;
  tip: THREE.Vector3;
  /** Every fingertip found, ordered across the palm; the middle one is `tip`. */
  tips: THREE.Vector3[];
}

/**
 * Finds the middle finger of the hand an eye sits on, and the line from the palm along it.
 * Fingertips (thumb included) are the points farthest from the palm in their neighbourhood. They
 * are ordered by angle across the palm and the middle one is taken. The line runs from the eye to
 * the centre of that finger's outer half.
 */
export function middleFinger(
  eye: THREE.Vector3,
  facing: THREE.Vector3,
  armPoints: readonly THREE.Vector3[],
): MiddleFinger | undefined {
  // The hand: points near the palm. Fingertips are the farthest points from the palm in their
  // neighbourhood; hits at the edge of the search radius are forearm, not fingers.
  const hand = armPoints.filter((point) => point.distanceTo(eye) < HAND_RADIUS);
  const tips: THREE.Vector3[] = [];
  for (const point of hand) {
    const d = point.distanceTo(eye);
    if (d < PALM_RADIUS * 2 || d > HAND_RADIUS - EDGE_MARGIN) continue;
    const isTip = hand.every(
      (other) => other.distanceTo(point) >= TIP_NEIGHBOURHOOD || other.distanceTo(eye) <= d,
    );
    if (isTip && !tips.some((tip) => tip.distanceTo(point) < TIP_NEIGHBOURHOOD)) tips.push(point);
  }
  if (tips.length === 0) return undefined;
  // Not every tip is a finger. The forearm runs back towards the nexus (the arm point farthest
  // from the eye); a tip pointing back along it is forearm. Thumbs point sideways at most, so
  // anything further back than that is dropped. Bumps on the palm are dropped by length: every
  // finger reaches at least 75% as far as the longest.
  let nexus = eye;
  let farthest = -1;
  for (const point of armPoints) {
    const d = point.distanceToSquared(eye);
    if (d > farthest) {
      farthest = d;
      nexus = point;
    }
  }
  const back = nexus.clone().sub(eye).normalize();
  const forward = tips.filter((tip) => tip.clone().sub(eye).normalize().dot(back) < MAX_BACKWARD);
  const longest = Math.max(...forward.map((tip) => tip.distanceTo(eye)));
  const fingers = forward.filter((tip) => tip.distanceTo(eye) >= longest * 0.75);
  if (fingers.length === 0) return undefined;

  // Order the tips across the palm: angle around the eye, in the eye's plane, measured from the
  // mean tip direction so the fan never wraps.
  const flat = (v: THREE.Vector3): THREE.Vector3 => {
    const d = v.clone().sub(eye);
    return d.addScaledVector(facing, -d.dot(facing));
  };
  const mean = new THREE.Vector3();
  for (const tip of fingers) mean.add(flat(tip).normalize());
  mean.normalize();
  const side = new THREE.Vector3().crossVectors(facing, mean);
  const ordered = fingers
    .map((tip) => ({ tip, angle: Math.atan2(flat(tip).dot(side), flat(tip).dot(mean)) }))
    .sort((p, q) => p.angle - q.angle);
  const tip = ordered[Math.floor(ordered.length / 2)]?.tip;
  if (tip === undefined) return undefined;

  // The finger: its outer half, nearer this tip than any other.
  const reach = tip.distanceTo(eye);
  const centre = new THREE.Vector3();
  let count = 0;
  for (const point of hand) {
    const own = point.distanceTo(tip);
    if (own > reach * 0.5) continue;
    if (fingers.every((other) => other === tip || point.distanceTo(other) > own)) {
      centre.add(point);
      count += 1;
    }
  }
  if (count === 0) centre.copy(tip);
  else centre.divideScalar(count);
  const direction = centre.clone().sub(eye);
  if (direction.lengthSq() < 1e-8) return undefined;
  return { direction: direction.normalize(), centre, tip, tips: ordered.map((o) => o.tip) };
}

/** The axis an arm eye's iris follows: from the palm along the middle finger. */
export function palmAxis(
  eye: THREE.Vector3,
  facing: THREE.Vector3,
  armPoints: readonly THREE.Vector3[],
): THREE.Vector3 | undefined {
  return middleFinger(eye, facing, armPoints)?.direction;
}

/**
 * The direction an eye faces, in world space: the axis its node scale flattens most (the eye
 * geometry is a sphere flattened by its scale).
 */
export function eyeFacing(mesh: THREE.Mesh): THREE.Vector3 {
  mesh.updateWorldMatrix(true, false);
  const geometry = mesh.geometry;
  geometry.computeBoundingBox();
  const size = geometry.boundingBox?.getSize(new THREE.Vector3()) ?? new THREE.Vector3(1, 1, 1);
  const worldScale = mesh.getWorldScale(new THREE.Vector3());
  const dims = [size.x * worldScale.x, size.y * worldScale.y, size.z * worldScale.z];
  const thin = [0, 1, 2].sort((p, q) => (dims[p] ?? 0) - (dims[q] ?? 0))[0] ?? 1;
  return new THREE.Vector3(thin === 0 ? 1 : 0, thin === 1 ? 1 : 0, thin === 2 ? 1 : 0)
    .applyQuaternion(mesh.getWorldQuaternion(new THREE.Quaternion()))
    .normalize();
}

/**
 * Turns an eye to face straight forward (+z or -z, whichever it was nearer), so its disc stands
 * vertical and the iris reads upright from every camera angle.
 */
export function standUpright(mesh: THREE.Mesh): void {
  const facing = eyeFacing(mesh);
  const forward = new THREE.Vector3(0, 0, facing.z < 0 ? -1 : 1);
  const turn = new THREE.Quaternion().setFromUnitVectors(facing, forward);
  const world = mesh.getWorldQuaternion(new THREE.Quaternion()).premultiply(turn);
  const parent = new THREE.Quaternion();
  mesh.parent?.getWorldQuaternion(parent);
  mesh.quaternion.copy(parent.invert().multiply(world));
  mesh.updateWorldMatrix(true, false);
}

/**
 * Gives an eye mesh its own 2D coordinates, each running -1 to 1 over the eye disc: y along
 * `up` (projected flat onto the eye) and x across it. The eye geometry is a sphere flattened by
 * its node scale, so the facing direction is the node's most-flattened axis. The coordinates are
 * stored on the geometry, so they stay with the eye when it moves with the palm.
 */
export function eyeCoordinates(mesh: THREE.Mesh, up: THREE.Vector3): void {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  if (position === undefined) return;
  const facing = eyeFacing(mesh);

  // Up, flattened onto the eye. If up runs straight through the eye, fall back to world up,
  // then to any direction across the eye.
  let eyeUp = up.clone().addScaledVector(facing, -up.dot(facing));
  if (eyeUp.lengthSq() < 1e-6) eyeUp = WORLD_UP.clone().addScaledVector(facing, -facing.y);
  if (eyeUp.lengthSq() < 1e-6)
    eyeUp = new THREE.Vector3(1, 0, 0).addScaledVector(facing, -facing.x);
  eyeUp.normalize();
  const across = new THREE.Vector3().crossVectors(eyeUp, facing).normalize();

  const centre = mesh.getWorldPosition(new THREE.Vector3());
  const world = new THREE.Vector3();
  const offsets: number[] = [];
  let radius = 0;
  for (let i = 0; i < position.count; i += 1) {
    world.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).sub(centre);
    const x = world.dot(across);
    const y = world.dot(eyeUp);
    offsets.push(x, y);
    radius = Math.max(radius, Math.hypot(x, y));
  }
  // Keep the eye's frame (in the mesh's own space) so the gaze can tell which way is across and up.
  const toLocal = mesh.getWorldQuaternion(new THREE.Quaternion()).invert();
  mesh.userData.eyeFrame = {
    across: across.clone().applyQuaternion(toLocal),
    up: eyeUp.clone().applyQuaternion(toLocal),
    facing: facing.clone().applyQuaternion(toLocal),
  };
  const scale = radius > 0 ? 1 / radius : 1;
  geometry.setAttribute(
    'eyeUv',
    new THREE.BufferAttribute(
      Float32Array.from(offsets, (value) => value * scale),
      2,
    ),
  );
}

/** World-space points of every non-eye mesh under `root`: the arm the eyes sit on. */
function armPointsOf(root: THREE.Object3D): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || obj.name.startsWith('eye_')) return;
    const position = obj.geometry.getAttribute('position');
    if (position === undefined) return;
    for (let i = 0; i < position.count; i += 1) {
      points.push(
        new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(obj.matrixWorld),
      );
    }
  });
  return points;
}

/**
 * Swaps the material on every eye mesh (nodes named `eye_*`) under `root`, and orients each eye:
 * arm eyes (`eye_arm_*`) run along the middle finger through the palm, the face eye
 * (`eye_face_*`) is enlarged and stood upright facing forward, and any other eye follows world up.
 */
export function applyEyeMaterial(
  root: THREE.Object3D,
  options?: EyeOptions,
  /** The arm's surface points (world), when not every mesh point under `root` is arm (long arms). */
  givenArmPoints?: THREE.Vector3[],
): number {
  root.updateMatrixWorld(true);
  let armPoints: THREE.Vector3[] | undefined = givenArmPoints;
  let count = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.name.startsWith('eye_')) return;
    let up = WORLD_UP;
    if (obj.name.startsWith('eye_face')) {
      obj.scale.multiplyScalar(FACE_EYE_SCALE);
      standUpright(obj);
    }
    if (obj.name.startsWith('eye_arm')) {
      armPoints ??= armPointsOf(root);
      const eye = obj.getWorldPosition(new THREE.Vector3());
      up = palmAxis(eye, eyeFacing(obj), armPoints) ?? WORLD_UP;
    }
    // Clone the geometry so the eye's own coordinates do not leak into any shared buffer.
    obj.geometry = obj.geometry.clone();
    eyeCoordinates(obj, up);
    obj.material = createEyeMaterial(options);
    count += 1;
  });
  return count;
}

/** Advances the eye clock on every eye material under `root`. */
export function setEyeTime(root: THREE.Object3D, seconds: number): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const uniforms = uniformsByMaterial.get(obj.material as THREE.Material);
    if (uniforms !== undefined) uniforms.uTime.value = seconds;
  });
}

/** The uniforms behind an eye material, or undefined for other materials. */
export function eyeUniformsOf(material: THREE.Material): EyeUniforms | undefined {
  return uniformsByMaterial.get(material);
}
