import * as THREE from 'three';
import { BODY_SHADING, GAZE, HOOD_VOID } from '../game/config';
import { eyeFacing } from './eye-material';

/**
 * Body shading (M2.4): the body keeps its baked colour and normal maps (the high-poly detail),
 * is pulled towards grey so it reads as the dark, muted figure of the reference art, takes a
 * faint red rim from behind, and sways slowly like breathing. The sway is a vertex offset, so
 * the body's shadow depth pass does not follow it; for a shift this small that is not visible.
 *
 * Hood void (M2.5): an elliptical region behind the face eye fades to pure black, so the hood
 * reads as empty and the eye floats in darkness. Width and height are measured across the hood,
 * depth along the eye's facing axis (the void is fully black at the eye and fades out in front).
 */
export interface BodyUniforms {
  uTime: THREE.IUniform<number>;
  uSaturation: THREE.IUniform<number>;
  uRimColour: THREE.IUniform<THREE.Color>;
  uRimStrength: THREE.IUniform<number>;
  uRimPower: THREE.IUniform<number>;
  uBreathAmount: THREE.IUniform<number>;
  uBreathRate: THREE.IUniform<number>;
  uHoodOn: THREE.IUniform<number>;
  uHoodCentre: THREE.IUniform<THREE.Vector3>;
  uHoodAxis: THREE.IUniform<THREE.Vector3>;
  uHoodUp: THREE.IUniform<THREE.Vector3>;
  uHoodSide: THREE.IUniform<THREE.Vector3>;
  uHoodWidth: THREE.IUniform<number>;
  uHoodHeight: THREE.IUniform<number>;
  uHoodDepth: THREE.IUniform<number>;
  uHoodLift: THREE.IUniform<number>;
  /** Figure scale: the hood uniforms are in figure units, the world position is scaled. */
  uHoodScale: THREE.IUniform<number>;
  /** The head's turn: yaw about the vertical, then pitch about the side (positive pitch looks down). */
  uHeadAngles: THREE.IUniform<THREE.Vector2>;
  /** The head's pivot and the neck's low and high ends, in the body mesh's own coordinates. */
  uHeadPivot: THREE.IUniform<THREE.Vector3>;
  uHeadBand: THREE.IUniform<THREE.Vector2>;
}

const uniformsByMaterial = new WeakMap<THREE.Material, BodyUniforms>();

const VERTEX_HEAD = /* glsl */ `
uniform float uTime;
uniform float uBreathAmount;
uniform float uBreathRate;
uniform vec2 uHeadAngles;
uniform vec3 uHeadPivot;
uniform vec2 uHeadBand;
varying vec3 vHoodWorld;

// The neck: everything above it turns with the head, and the turn fades in across the neck, so
// the cloth twists instead of tearing. R = yaw (about y) after pitch (about x).
mat3 headTurn(float height) {
  float t = smoothstep(uHeadBand.x, uHeadBand.y, height);
  float cy = cos(uHeadAngles.x * t);
  float sy = sin(uHeadAngles.x * t);
  float cx = cos(uHeadAngles.y * t);
  float sx = sin(uHeadAngles.y * t);
  mat3 ry = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx);
  return ry * rx;
}
`;

const VERTEX_NORMAL = /* glsl */ `
{
  mat3 headR = headTurn(position.y);
  objectNormal = headR * objectNormal;
#ifdef USE_TANGENT
  objectTangent = headR * objectTangent;
#endif
}
`;

const VERTEX_BREATH = /* glsl */ `
transformed = uHeadPivot + headTurn(position.y) * (transformed - uHeadPivot);
transformed.z += sin(uTime * uBreathRate) * uBreathAmount * clamp((position.y + 0.9) / 1.05, 0.0, 1.0);
`;

/** The hood void's world position, after skinning (a rigged body's head moves the hood with it). */
const VERTEX_HOOD = /* glsl */ `
vHoodWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

const FRAGMENT_HEAD = /* glsl */ `
uniform float uSaturation;
uniform vec3 uRimColour;
uniform float uRimStrength;
uniform float uRimPower;
uniform float uHoodOn;
uniform vec3 uHoodCentre;
uniform vec3 uHoodAxis;
uniform vec3 uHoodUp;
uniform vec3 uHoodSide;
uniform float uHoodWidth;
uniform float uHoodHeight;
uniform float uHoodDepth;
uniform float uHoodLift;
uniform float uHoodScale;
varying vec3 vHoodWorld;
`;

const FRAGMENT_MAP = /* glsl */ `
diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114))), diffuseColor.rgb, uSaturation);
float hoodVoid = 0.0;
if (uHoodOn > 0.5) {
  vec3 hd = (vHoodWorld - uHoodCentre) / max(uHoodScale, 1e-4) - uHoodUp * uHoodLift;
  float along = dot(hd, uHoodAxis);
  vec2 across = vec2(dot(hd, uHoodSide) / max(uHoodWidth, 0.001), dot(hd, uHoodUp) / max(uHoodHeight, 0.001));
  float inside = 1.0 - smoothstep(1.0, 1.3, length(across));
  float deep = 1.0 - smoothstep(0.0, max(uHoodDepth, 0.001), along);
  hoodVoid = inside * deep;
}
`;

const FRAGMENT_EMISSIVE = /* glsl */ `
{
  float bodyRim = pow(1.0 - max(dot(normalize(normal), normalize(vViewPosition)), 0.0), uRimPower);
  totalEmissiveRadiance += uRimColour * bodyRim * uRimStrength * (1.0 - hoodVoid);
}
`;

/** Creates the body material. Source colour and normal maps are reused, so the detail stays. */
export function createBodyMaterial(
  source: THREE.MeshStandardMaterial | null,
): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    map: source?.map ?? null,
    normalMap: source?.normalMap ?? null,
    roughness: source?.roughness ?? 0.9,
    metalness: 0,
  });

  const uniforms: BodyUniforms = {
    uTime: { value: 0 },
    uSaturation: { value: BODY_SHADING.saturation },
    uRimColour: { value: new THREE.Color(BODY_SHADING.rimColour) },
    uRimStrength: { value: BODY_SHADING.rimStrength },
    uRimPower: { value: BODY_SHADING.rimPower },
    uBreathAmount: { value: BODY_SHADING.breathAmount },
    uBreathRate: { value: BODY_SHADING.breathRate },
    uHoodOn: { value: 0 },
    uHoodCentre: { value: new THREE.Vector3() },
    uHoodAxis: { value: new THREE.Vector3(0, 0, 1) },
    uHoodUp: { value: new THREE.Vector3(0, 1, 0) },
    uHoodSide: { value: new THREE.Vector3(1, 0, 0) },
    uHoodWidth: { value: HOOD_VOID.width },
    uHoodHeight: { value: HOOD_VOID.height },
    uHoodDepth: { value: HOOD_VOID.depth },
    uHoodLift: { value: HOOD_VOID.lift },
    uHoodScale: { value: 1 },
    uHeadAngles: { value: new THREE.Vector2() },
    uHeadPivot: { value: new THREE.Vector3(GAZE.pivot.x, GAZE.pivot.y, GAZE.pivot.z) },
    uHeadBand: { value: new THREE.Vector2(GAZE.neckLow, GAZE.neckHigh) },
  };
  uniformsByMaterial.set(material, uniforms);

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERTEX_NORMAL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BREATH}`)
      .replace('#include <project_vertex>', `${VERTEX_HOOD}\n#include <project_vertex>`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_HEAD}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${FRAGMENT_MAP}`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\n${FRAGMENT_EMISSIVE}`,
      )
      .replace(
        '#include <opaque_fragment>',
        'outgoingLight *= 1.0 - hoodVoid;\n#include <opaque_fragment>',
      );
  };
  material.customProgramCacheKey = () => 'body-shading-v4';
  return material;
}

/** Swaps the body's standard materials under `root` for the body material. Eyes are left alone. */
export function applyBodyShading(root: THREE.Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || obj.name.startsWith('eye_')) return;
    const current = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const source = current instanceof THREE.MeshStandardMaterial ? current : null;
    obj.material = createBodyMaterial(source);
    count += 1;
  });
  return count;
}

export interface HoodFrame {
  centre: THREE.Vector3;
  /** Out of the hood, along the face eye's facing. */
  axis: THREE.Vector3;
  /** World up, flattened across the hood. */
  up: THREE.Vector3;
  side: THREE.Vector3;
}

/** The hood's frame from the face eye: centre at the eye, axis pointing out of the hood. */
export function hoodFrame(eye: THREE.Mesh, bodyMiddle: THREE.Vector3): HoodFrame {
  const centre = eye.getWorldPosition(new THREE.Vector3());
  const axis = eyeFacing(eye);
  if (axis.dot(centre.clone().sub(bodyMiddle)) < 0) axis.negate();
  let up = new THREE.Vector3(0, 1, 0).addScaledVector(axis, -axis.y);
  if (up.lengthSq() < 1e-6) up = new THREE.Vector3(0, 0, 1).addScaledVector(axis, -axis.z);
  up.normalize();
  const side = new THREE.Vector3().crossVectors(up, axis).normalize();
  return { centre, axis, up, side };
}

/**
 * Places the hood void on the face eye under `root` and turns it on, at the configured size.
 * Run after the eye material, which stands the face eye upright. Undefined with no face eye.
 */
export function fitHoodVoid(root: THREE.Object3D): HoodFrame | undefined {
  root.updateMatrixWorld(true);
  let eye: THREE.Mesh | undefined;
  const middle = new THREE.Vector3();
  let count = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.name.startsWith('eye_face')) {
      eye ??= obj;
      return;
    }
    if (obj.name.startsWith('eye_')) return;
    obj.geometry.computeBoundingBox();
    const box = obj.geometry.boundingBox;
    if (box === null) return;
    middle.add(box.getCenter(new THREE.Vector3()).applyMatrix4(obj.matrixWorld));
    count += 1;
  });
  if (eye === undefined || count === 0) return undefined;
  const frame = hoodFrame(eye, middle.divideScalar(count));

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const uniforms = uniformsByMaterial.get(obj.material as THREE.Material);
    if (uniforms === undefined) return;
    uniforms.uHoodOn.value = 1;
    uniforms.uHoodCentre.value.copy(frame.centre);
    uniforms.uHoodAxis.value.copy(frame.axis);
    uniforms.uHoodUp.value.copy(frame.up);
    uniforms.uHoodSide.value.copy(frame.side);
  });
  return frame;
}

/** Advances the breathing clock on every body material under `root`. */
export function setBodyTime(root: THREE.Object3D, seconds: number): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const material = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (material === undefined) return;
    const uniforms = uniformsByMaterial.get(material);
    if (uniforms !== undefined) uniforms.uTime.value = seconds;
  });
}

/** Test and debug hook: the uniforms behind a body material, or undefined for other materials. */
export function bodyUniformsOf(material: THREE.Material): BodyUniforms | undefined {
  return uniformsByMaterial.get(material);
}
