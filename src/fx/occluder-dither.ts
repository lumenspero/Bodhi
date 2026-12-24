import * as THREE from 'three';

/**
 * Occluder dither (M4.2 aim camera). A fragment fades out when it sits between the camera and
 * the aim point, close to the line of sight, so the body never hides the reticle. The fade is a
 * screen-door dither, so no blending or sorting is needed.
 */
export interface OccluderUniforms {
  readonly cam: { value: THREE.Vector3 };
  readonly look: { value: THREE.Vector3 };
  readonly radius: { value: number };
  /** 0 when off, 1 when the fade is fully on. */
  readonly amount: { value: number };
  /** Most of the body that is ever cut away, 0 to 1. Below 1 the body stays visible as a stipple. */
  readonly maxFade: { value: number };
}

export function createOccluderUniforms(radius: number, maxFade: number): OccluderUniforms {
  return {
    maxFade: { value: maxFade },
    cam: { value: new THREE.Vector3() },
    look: { value: new THREE.Vector3() },
    radius: { value: radius },
    amount: { value: 0 },
  };
}

/**
 * How much a point fades: 1 on the sight line between the camera and the look point, 0 away from
 * it. It is the same as the GLSL in `applyOccluderDither`, kept here so it can be tested.
 */
export function occluderFade(
  point: THREE.Vector3,
  cam: THREE.Vector3,
  look: THREE.Vector3,
  radius: number,
): number {
  const axis = new THREE.Vector3().subVectors(look, cam);
  const length = axis.length();
  if (length <= 0) return 0;
  axis.divideScalar(length);
  const offset = new THREE.Vector3().subVectors(point, cam);
  const along = offset.dot(axis);
  if (along <= 0 || along >= length) return 0;
  const perpendicular = offset.addScaledVector(axis, -along).length();
  // The band is an angle, so it covers the same part of the screen whatever the distance.
  const angle = Math.atan2(perpendicular, along);
  const t = THREE.MathUtils.clamp((angle - radius * 0.5) / (radius * 0.5), 0, 1);
  return 1 - t * t * (3 - 2 * t);
}

const GLSL_FUNCTIONS = /* glsl */ `
uniform vec3 uOccCam;
uniform vec3 uOccLook;
uniform float uOccRadius;
uniform float uOccAmount;
uniform float uOccMax;
varying vec3 vOccWorld;
float occluderFade(vec3 p, vec3 cam, vec3 look, float radius) {
  vec3 axis = look - cam;
  float len = length(axis);
  vec3 dir = axis / max(len, 1e-4);
  vec3 offset = p - cam;
  float t = dot(offset, dir);
  if (t <= 0.0 || t >= len) return 0.0;
  float r = length(offset - dir * t);
  float angle = atan(r, t);
  float k = clamp((angle - radius * 0.5) / (radius * 0.5), 0.0, 1.0);
  return 1.0 - k * k * (3.0 - 2.0 * k);
}
// 4x4 Bayer threshold: an even, ordered stipple that reads as see-through, not as noise.
float occBayer(vec2 p) {
  vec2 c = mod(floor(p), 4.0);
  int i = int(c.x) + int(c.y) * 4;
  float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[i] + 0.5) / 16.0;
}
`;

/** Patches a standard material so its fragments dither out near the sight line. */
export function applyOccluderDither(
  material: THREE.MeshStandardMaterial,
  uniforms: OccluderUniforms,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOccCam = uniforms.cam;
    shader.uniforms.uOccLook = uniforms.look;
    shader.uniforms.uOccRadius = uniforms.radius;
    shader.uniforms.uOccAmount = uniforms.amount;
    shader.uniforms.uOccMax = uniforms.maxFade;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOccWorld;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvOccWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLSL_FUNCTIONS}`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
float occBand = occluderFade(vOccWorld, uOccCam, uOccLook, uOccRadius) * uOccAmount;
if (occBayer(gl_FragCoord.xy) < occBand * uOccMax) discard;`,
      );
  };
  material.customProgramCacheKey = () => 'occluder-dither';
  // A material already drawn keeps its old shader until it is told to rebuild.
  material.needsUpdate = true;
}
