import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyEyeMaterial, eyeUniformsOf } from '../src/fx/eye-material';
import { applyDissolve, dissolveOf, setDissolve } from '../src/fx/dissolve';

function makeRig(): { root: THREE.Group; arm: THREE.Mesh; eye: THREE.Mesh } {
  const root = new THREE.Group();
  const arm = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  arm.name = 'arm_0_mesh';
  const eye = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
  eye.name = 'eye_arm_0_9';
  eye.scale.set(0.02, 0.01, 0.02);
  root.add(arm, eye);
  applyEyeMaterial(root);
  return { root, arm, eye };
}

/** Runs a standard material's shader patch on a minimal shader, returning the patched source. */
function compileStandard(material: THREE.MeshStandardMaterial): {
  vertexShader: string;
  fragmentShader: string;
  uniforms: Record<string, unknown>;
} {
  const shader = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: '#include <common>\n#include <project_vertex>',
    fragmentShader: '#include <common>\n#include <emissivemap_fragment>',
  };
  material.onBeforeCompile(
    shader as unknown as Parameters<typeof material.onBeforeCompile>[0],
    {} as THREE.WebGLRenderer,
  );
  return shader;
}

describe('dissolve', () => {
  it('starts whole and gives each root its own front', () => {
    const { root, arm } = makeRig();
    const handle = applyDissolve(root);
    expect(handle.uDissolve.value).toBe(0);
    expect(dissolveOf(root)).toBe(handle);
    expect(dissolveOf(arm)).toBeUndefined();
  });

  it('sets progress and clamps it between 0 and 1', () => {
    const { root } = makeRig();
    const handle = applyDissolve(root);
    expect(setDissolve(root, 0.4)).toBe(true);
    expect(handle.uDissolve.value).toBe(0.4);
    setDissolve(root, 3);
    expect(handle.uDissolve.value).toBe(1);
    setDissolve(root, -1);
    expect(handle.uDissolve.value).toBe(0);
  });

  it('returns false for a root that has not been dissolved', () => {
    expect(setDissolve(new THREE.Group(), 0.5)).toBe(false);
  });

  it('shares the same dissolve uniforms with the eyes on the part', () => {
    const { root, eye } = makeRig();
    const handle = applyDissolve(root);
    const eyeUniforms = eyeUniformsOf(eye.material as THREE.Material);
    expect(eye.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect((eye.material as THREE.ShaderMaterial).uniforms.uDissolve).toBe(handle.uDissolve);
    expect(eyeUniforms).toBeDefined();
  });

  it('patches standard materials to discard and glow at the front', () => {
    const { root, arm } = makeRig();
    applyDissolve(root);
    const shader = compileStandard(arm.material as THREE.MeshStandardMaterial);
    expect(shader.fragmentShader).toContain('discard');
    expect(shader.fragmentShader).toContain('dissolveEdgeMask()');
    expect(shader.vertexShader).toContain('vDissolveWorld');
    expect(shader.uniforms.uDissolve).toBeDefined();
  });

  it('does not patch a material twice when applied again', () => {
    const { root, arm } = makeRig();
    applyDissolve(root);
    applyDissolve(root);
    const shader = compileStandard(arm.material as THREE.MeshStandardMaterial);
    expect(shader.fragmentShader.split('dissolveEdgeMask()').length).toBe(3);
  });
});
