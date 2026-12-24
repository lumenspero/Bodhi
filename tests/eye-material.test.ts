import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  EYE_DEFAULTS,
  applyEyeMaterial,
  createEyeMaterial,
  eyeCoordinates,
  eyeUniformsOf,
  middleFinger,
  standUpright,
  setEyeTime,
} from '../src/fx/eye-material';

describe('eye material', () => {
  it('uses the fiery iris colours and starts fully open with no flash', () => {
    const material = createEyeMaterial();
    expect(material).toBeInstanceOf(THREE.ShaderMaterial);

    const uniforms = eyeUniformsOf(material);
    expect(uniforms?.uIris.value.getHex()).toBe(new THREE.Color(EYE_DEFAULTS.iris).getHex());
    expect(uniforms?.uCore.value.getHex()).toBe(new THREE.Color(EYE_DEFAULTS.core).getHex());
    expect(uniforms?.uOpen.value).toBe(1);
    expect(uniforms?.uFlash.value).toBe(0);
  });

  it('gives each eye its own uniforms, so pulse and flash can differ', () => {
    const a = createEyeMaterial();
    const b = createEyeMaterial();
    const ua = eyeUniformsOf(a);
    if (ua === undefined) throw new Error('expected uniforms');
    ua.uFlash.value = 1;
    expect(eyeUniformsOf(b)?.uFlash.value).toBe(0);
  });

  it('replaces only the eye meshes under a root', () => {
    const root = new THREE.Group();
    const eye = new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshStandardMaterial());
    eye.name = 'eye_face_8';
    const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    body.name = 'bodhi_body';
    const bodyMaterial = body.material;
    root.add(eye, body);

    expect(applyEyeMaterial(root)).toBe(1);
    expect(eye.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(body.material).toBe(bodyMaterial);
  });

  it('advances the clock on every eye under a root', () => {
    const root = new THREE.Group();
    const eye = new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshStandardMaterial());
    eye.name = 'eye_arm_1_6';
    root.add(eye);
    applyEyeMaterial(root);
    setEyeTime(root, 4.25);
    expect(eyeUniformsOf(eye.material as THREE.Material)?.uTime.value).toBe(4.25);
  });

  it('runs the palm axis along the middle finger, not the outer ones', () => {
    // A forearm along +x to a palm eye at x = 0.6, facing +z, with five fingers fanned in the
    // xy plane. The middle finger points along +x; the outer ones fan out to either side.
    const points: THREE.Vector3[] = [];
    for (let x = 0; x <= 0.55; x += 0.005) {
      for (let k = 0; k < 6; k += 1) {
        const a = (k / 6) * Math.PI * 2;
        points.push(new THREE.Vector3(x, 0.04 * Math.cos(a), 0.04 * Math.sin(a)));
      }
    }
    const eye = new THREE.Vector3(0.6, 0, 0);
    const fingers: [number, number][] = [
      [-0.9, 0.16],
      [-0.45, 0.2],
      [0, 0.24],
      [0.45, 0.21],
      [0.9, 0.17],
    ];
    for (const [angle, length] of fingers) {
      const dir = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
      for (let s = 0.02; s <= length; s += 0.004) points.push(eye.clone().addScaledVector(dir, s));
    }
    const finger = middleFinger(eye, new THREE.Vector3(0, 0, 1), points);
    expect(finger?.direction.x).toBeGreaterThan(0.99);
    expect(Math.abs(finger?.direction.y ?? 1)).toBeLessThan(0.05);
  });

  it('stands a slanted face eye vertical, facing forward', () => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
    eye.scale.set(0.02, 0.01, 0.02);
    // Flattened along local y, turned to face roughly forward but tipped and rolled.
    eye.rotation.set(Math.PI / 2 - 0.4, 0.3, 0.5);
    standUpright(eye);
    const facing = new THREE.Vector3(0, 1, 0).applyQuaternion(eye.quaternion);
    expect(Math.abs(facing.z)).toBeGreaterThan(0.999);
  });

  it("stands a tilted eye upright: world up maps to the eye coordinates' y", () => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8), new THREE.MeshBasicMaterial());
    // Flattened along local y, then turned so it faces +z with a 30 degree roll.
    eye.scale.set(0.02, 0.01, 0.02);
    eye.rotation.set(Math.PI / 2, 0, Math.PI / 6);
    eyeCoordinates(eye, new THREE.Vector3(0, 1, 0));

    const uv = eye.geometry.getAttribute('eyeUv');
    const position = eye.geometry.getAttribute('position');
    // The vertex highest in the world sits at the top of the eye coordinates, centred across.
    let top = 0;
    let topY = -Infinity;
    const world = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
      world.fromBufferAttribute(position, i).applyMatrix4(eye.matrixWorld);
      if (world.y > topY) {
        topY = world.y;
        top = i;
      }
    }
    expect(uv.getY(top)).toBeGreaterThan(0.95);
    expect(Math.abs(uv.getX(top))).toBeLessThan(0.1);
  });

  it('enlarges the face eye and leaves its arm eyes at full size', () => {
    const root = new THREE.Group();
    const face = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
    face.name = 'eye_face_8';
    face.scale.set(0.02, 0.01, 0.02);
    const arm = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
    arm.name = 'eye_arm_0_9';
    arm.scale.set(0.02, 0.01, 0.02);
    root.add(face, arm);
    applyEyeMaterial(root);
    expect(face.scale.x).toBeCloseTo(0.03);
    expect(arm.scale.x).toBeCloseTo(0.02);
  });
});
