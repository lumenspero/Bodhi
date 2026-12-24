import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyEyeMaterial, eyeUniformsOf } from '../src/fx/eye-material';
import { EYE_TIMING, EyeController, approach, decayFlash } from '../src/fx/eye-state';

function makeRig(): { root: THREE.Group; face: THREE.Mesh; arm: THREE.Mesh; body: THREE.Mesh } {
  const root = new THREE.Group();
  const face = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
  face.name = 'eye_face_8';
  face.scale.set(0.02, 0.01, 0.02);
  const arm = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
  arm.name = 'eye_arm_0_9';
  arm.scale.set(0.02, 0.01, 0.02);
  const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  body.name = 'bodhi_body';
  root.add(face, arm, body);
  applyEyeMaterial(root);
  return { root, face, arm, body };
}

function uniformsOf(mesh: THREE.Mesh) {
  const uniforms = eyeUniformsOf(mesh.material as THREE.Material);
  if (uniforms === undefined) throw new Error('expected eye uniforms');
  return uniforms;
}

describe('eye state helpers', () => {
  it('approaches the target without overshooting', () => {
    expect(approach(0, 1, 6, 0)).toBe(0);
    const step = approach(0, 1, 6, 0.1);
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(1);
    expect(approach(0.9, 1, 6, 50)).toBeLessThanOrEqual(1);
  });

  it('halves a flash every half-life', () => {
    expect(decayFlash(1, EYE_TIMING.flashHalfLifeSec, EYE_TIMING.flashHalfLifeSec)).toBeCloseTo(
      0.5,
    );
  });
});

describe('EyeController', () => {
  it('finds the eye meshes under the root and ignores the body', () => {
    const { root } = makeRig();
    expect(new EyeController(root).eyeCount).toBe(2);
  });

  it('starts fully open with no flash', () => {
    const { root, face } = makeRig();
    const controller = new EyeController(root);
    controller.update(0);
    expect(uniformsOf(face).uOpen.value).toBe(1);
    expect(uniformsOf(face).uFlash.value).toBe(0);
  });

  it('closes and reopens the eyelid on every eye', () => {
    const { root, face, arm } = makeRig();
    const controller = new EyeController(root);
    controller.setOpen(0);
    for (let i = 0; i < 20; i += 1) controller.update(0.1);
    expect(uniformsOf(face).uOpen.value).toBeLessThan(0.01);
    expect(uniformsOf(arm).uOpen.value).toBeLessThan(0.01);

    controller.setOpen(1);
    for (let i = 0; i < 20; i += 1) controller.update(0.1);
    expect(uniformsOf(face).uOpen.value).toBeGreaterThan(0.99);
  });

  it('flashes only the named eye, then fades it to zero', () => {
    const { root, face, arm } = makeRig();
    const controller = new EyeController(root);
    expect(controller.hit('eye_face_8')).toBe(true);
    expect(controller.hit('eye_missing')).toBe(false);

    controller.update(0);
    expect(uniformsOf(face).uFlash.value).toBe(1);
    expect(uniformsOf(arm).uFlash.value).toBe(0);

    for (let i = 0; i < 20; i += 1) controller.update(0.1);
    expect(uniformsOf(face).uFlash.value).toBe(0);
  });

  it('sets the pulse amplitude on every eye and clamps it at zero', () => {
    const { root, face, arm } = makeRig();
    const controller = new EyeController(root);
    controller.setPulse(0.8);
    expect(uniformsOf(face).uPulse.value).toBe(0.8);
    expect(uniformsOf(arm).uPulse.value).toBe(0.8);
    controller.setPulse(-1);
    expect(uniformsOf(arm).uPulse.value).toBe(0);
  });

  it('flashes every eye at once', () => {
    const { root, face, arm } = makeRig();
    const controller = new EyeController(root);
    controller.hitAll();
    controller.update(0);
    expect(uniformsOf(face).uFlash.value).toBe(1);
    expect(uniformsOf(arm).uFlash.value).toBe(1);
  });

  it('shuts a protected palm completely but never the face, and opens the exposed one wide', () => {
    const { root, face, arm } = makeRig();
    const controller = new EyeController(root);
    const settle = (): void => {
      for (let i = 0; i < 40; i += 1) controller.update(0.1);
    };
    controller.setGuard([]);
    settle();
    expect(uniformsOf(arm).uOpen.value).toBeLessThan(0.005); // the shader draws nothing below this
    expect(uniformsOf(face).uOpen.value).toBeCloseTo(1);
    const calm = uniformsOf(face).uPulse.value;
    controller.setGuard(['eye_arm_0_9']);
    settle();
    expect(uniformsOf(arm).uOpen.value).toBeCloseTo(1);
    expect(uniformsOf(arm).uPulse.value).toBeGreaterThan(calm);
    expect(uniformsOf(face).uPulse.value).toBe(calm);
    controller.setGuard(undefined);
    settle();
    expect(uniformsOf(arm).uPulse.value).toBe(calm);
  });
});
