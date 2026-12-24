import * as THREE from 'three';

/**
 * How the bow turns in Branch's hand, and on his back, while he celebrates or falls. In play its
 * angle is set for aiming; with the arms overhead that puts it through the antlers, and on the floor
 * it stands 0.7 m through the boards. The paths were solved once against the posed body, antlers,
 * quiver and floor, for the least turning in the fist that clears them. A new clip needs new ones.
 *
 * Each row is a rotation (x, y, z, w), KEY_SECONDS apart from the start of the clip.
 */
const KEY_SECONDS = 0.1;

/** In the hand's bow mount, instead of the aiming tilt. */
// prettier-ignore
const VICTORY = [
  -0.34, 0.296, -0.115, 0.885,
  -0.521, 0.18, 0.081, 0.831,
  -0.632, -0.037, 0.302, 0.713,
  -0.598, -0.08, 0.323, 0.729,
  -0.567, -0.118, 0.338, 0.742,
  -0.533, -0.153, 0.349, 0.756,
  -0.504, -0.182, 0.358, 0.765,
  -0.477, -0.209, 0.367, 0.771,
  -0.453, -0.23, 0.377, 0.775,
  -0.34, -0.285, 0.369, 0.817,
  -0.324, -0.318, 0.375, 0.808,
  -0.315, -0.329, 0.379, 0.805,
  -0.307, -0.337, 0.384, 0.803,
  -0.302, -0.344, 0.385, 0.801,
  -0.299, -0.35, 0.386, 0.799,
  -0.298, -0.354, 0.387, 0.798,
  -0.298, -0.355, 0.388, 0.797,
  -0.298, -0.356, 0.389, 0.796,
  -0.3, -0.357, 0.389, 0.795,
  -0.3, -0.357, 0.389, 0.794,
  -0.298, -0.358, 0.389, 0.795,
  -0.297, -0.358, 0.388, 0.795,
  -0.298, -0.358, 0.388, 0.796,
  -0.297, -0.357, 0.389, 0.796,
  -0.297, -0.357, 0.39, 0.795,
  -0.297, -0.358, 0.389, 0.795,
  -0.298, -0.358, 0.389, 0.795,
  -0.3, -0.357, 0.389, 0.794,
  -0.303, -0.357, 0.391, 0.793,
  -0.306, -0.356, 0.392, 0.792,
  -0.31, -0.356, 0.391, 0.79,
  -0.313, -0.353, 0.396, 0.788,
  -0.316, -0.351, 0.397, 0.786,
  -0.332, -0.353, 0.402, 0.777,
  -0.348, -0.352, 0.407, 0.767,
  -0.365, -0.351, 0.412, 0.758,
  -0.385, -0.343, 0.421, 0.746,
  -0.399, -0.333, 0.439, 0.733,
  -0.409, -0.32, 0.462, 0.72,
  -0.417, -0.298, 0.495, 0.702,
  -0.427, -0.283, 0.513, 0.689,
  -0.44, -0.272, 0.526, 0.675,
  -0.437, -0.265, 0.533, 0.675,
  -0.433, -0.266, 0.529, 0.679,
  -0.434, -0.264, 0.529, 0.68,
  -0.435, -0.261, 0.528, 0.681,
  -0.437, -0.258, 0.526, 0.682,
];
// prettier-ignore
const FALL = [
  -0.308, 0.319, -0.147, 0.884,
  -0.354, 0.314, -0.14, 0.87,
  -0.385, 0.309, -0.136, 0.859,
  -0.408, 0.309, -0.129, 0.849,
  -0.423, 0.311, -0.125, 0.842,
  -0.432, 0.314, -0.121, 0.837,
  -0.435, 0.318, -0.121, 0.833,
  -0.438, 0.324, -0.122, 0.829,
  -0.439, 0.333, -0.126, 0.825,
  -0.439, 0.344, -0.132, 0.819,
  -0.439, 0.358, -0.14, 0.812,
  -0.438, 0.375, -0.15, 0.803,
  -0.438, 0.393, -0.161, 0.792,
  -0.43, 0.43, -0.175, 0.774,
  -0.42, 0.472, -0.195, 0.75,
  -0.416, 0.525, -0.224, 0.709,
  -0.386, 0.601, -0.268, 0.646,
  -0.354, 0.679, -0.303, 0.567,
  -0.317, 0.747, -0.334, 0.479,
  -0.257, 0.77, -0.376, 0.447,
  -0.25, 0.784, -0.373, 0.428,
  -0.237, 0.8, -0.371, 0.408,
  -0.218, 0.817, -0.369, 0.386,
  -0.194, 0.837, -0.368, 0.355,
  -0.165, 0.861, -0.361, 0.318,
  -0.131, 0.888, -0.345, 0.276,
  -0.113, 0.902, -0.339, 0.242,
  -0.112, 0.904, -0.345, 0.225,
  -0.108, 0.908, -0.344, 0.212,
  -0.104, 0.912, -0.344, 0.2,
  -0.104, 0.912, -0.347, 0.191,
  -0.108, 0.911, -0.352, 0.184,
  -0.108, 0.91, -0.359, 0.179,
];
/** On the back, from its usual pose: it turns flat as he lands on it, FALL_STORED_FROM seconds in. */
const FALL_STORED_FROM = 1.3;
// prettier-ignore
const FALL_STORED = [
  -0.008, 0.029, 0, 1.0,
  -0.012, 0.098, -0.001, 0.995,
  -0.016, 0.172, 0.001, 0.985,
  -0.028, 0.211, 0.004, 0.977,
  -0.06, 0.22, 0.008, 0.974,
  -0.184, 0.24, 0.065, 0.951,
  -0.313, 0.207, -0.072, 0.924,
  -0.215, 0.18, -0.018, 0.96,
  -0.177, 0.108, 0.029, 0.978,
  -0.139, 0.034, 0.064, 0.988,
  -0.083, 0.035, 0.122, 0.988,
  -0.036, 0.065, 0.177, 0.981,
  -0.003, 0.081, 0.019, 0.997,
  0.001, 0.091, 0.006, 0.996,
  0, 0.085, 0.018, 0.996,
  -0.002, 0.072, 0.039, 0.997,
  -0.005, 0.066, 0.062, 0.996,
  -0.008, 0.062, 0.073, 0.995,
  -0.008, 0.06, 0.08, 0.995,
  -0.009, 0.064, 0.147, 0.987,
];

/** Seconds in which the bow goes from its angle in play to the path in the hand. */
const EASE_SECONDS = 0.25;
/** On the back it also rises off the boards as he settles, in metres and seconds. */
const LIFT = { metres: 0.05, from: 1.9, until: 2.4 };

const a = new THREE.Quaternion();
const b = new THREE.Quaternion();
const path = new THREE.Quaternion();

function sample(keys: readonly number[], seconds: number, out: THREE.Quaternion): void {
  const last = keys.length / 4 - 1;
  const at = Math.min(last, Math.max(0, seconds / KEY_SECONDS));
  const i = Math.min(last - 1, Math.floor(at));
  a.fromArray(keys, i * 4).normalize();
  b.fromArray(keys, (i + 1) * 4).normalize();
  out.slerpQuaternions(a, b, at - i);
}

/**
 * Turns the bow in the hand for an ending. `grip` holds its angle in play, and is changed.
 * False for any other clip.
 */
export function endingGrip(clip: string, seconds: number, grip: THREE.Quaternion): boolean {
  const keys = clip === 'victory' ? VICTORY : clip === 'death_back' ? FALL : null;
  if (!keys) return false;
  sample(keys, seconds, path);
  grip.slerp(path, THREE.MathUtils.smoothstep(seconds, 0, EASE_SECONDS));
  return true;
}

/** Turns the bow on the back as he falls on it, and returns how far to lift it, in metres. */
export function endingBack(clip: string, seconds: number, turn: THREE.Quaternion): number {
  turn.identity();
  if (clip !== 'death_back') return 0;
  sample(FALL_STORED, seconds - FALL_STORED_FROM, turn);
  return LIFT.metres * THREE.MathUtils.smoothstep(seconds, LIFT.from, LIFT.until);
}
