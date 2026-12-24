import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyEyeMaterial } from '../src/fx/eye-material';
import {
  applyBodyShading,
  bodyUniformsOf,
  createBodyMaterial,
  fitHoodVoid,
  setBodyTime,
} from '../src/fx/body-shading';
import { BODY_SHADING, HOOD_VOID } from '../src/game/config';

function compile(material: THREE.MeshStandardMaterial): {
  vertexShader: string;
  fragmentShader: string;
  uniforms: Record<string, unknown>;
} {
  const shader = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>',
    fragmentShader:
      '#include <common>\n#include <map_fragment>\n#include <emissivemap_fragment>\n#include <opaque_fragment>',
  };
  material.onBeforeCompile(
    shader as unknown as Parameters<typeof material.onBeforeCompile>[0],
    {} as THREE.WebGLRenderer,
  );
  return shader;
}

describe('body shading', () => {
  it('keeps the baked colour and normal maps of the source material', () => {
    const source = new THREE.MeshStandardMaterial({
      map: new THREE.Texture(),
      normalMap: new THREE.Texture(),
    });
    const material = createBodyMaterial(source);
    expect(material.map).toBe(source.map);
    expect(material.normalMap).toBe(source.normalMap);
  });

  it('starts from the configured values', () => {
    const uniforms = bodyUniformsOf(createBodyMaterial(null));
    expect(uniforms?.uSaturation.value).toBe(BODY_SHADING.saturation);
    expect(uniforms?.uBreathAmount.value).toBe(BODY_SHADING.breathAmount);
  });

  it('adds the desaturation, rim and breathing to the shader', () => {
    const shader = compile(createBodyMaterial(null));
    expect(shader.vertexShader).toContain('uBreathAmount');
    expect(shader.fragmentShader).toContain('uSaturation');
    expect(shader.fragmentShader).toContain('bodyRim');
    expect(shader.uniforms.uSaturation).toBeDefined();
  });

  it('replaces the body materials and leaves the eyes alone', () => {
    const root = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    body.name = 'bodhi_body';
    const face = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
    face.name = 'eye_face_8';
    face.scale.set(0.02, 0.01, 0.02);
    root.add(body, face);
    applyEyeMaterial(root);
    const eyeMaterial = face.material;

    expect(applyBodyShading(root)).toBe(1);
    expect(body.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(bodyUniformsOf(body.material as THREE.Material)).toBeDefined();
    expect(face.material).toBe(eyeMaterial);
  });

  it('advances the breathing clock on the body', () => {
    const root = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    root.add(body);
    applyBodyShading(root);
    setBodyTime(root, 3.5);
    expect(bodyUniformsOf(body.material as THREE.Material)?.uTime.value).toBe(3.5);
  });
});

describe('hood void', () => {
  function rig(): { root: THREE.Group; body: THREE.Mesh } {
    const root = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(0.3, 16, 12),
      new THREE.MeshStandardMaterial(),
    );
    body.name = 'bodhi_body';
    const face = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial());
    face.name = 'eye_face_8';
    face.scale.set(0.02, 0.02, 0.01);
    face.position.set(0, 0.1, 0.25);
    root.add(body, face);
    applyEyeMaterial(root);
    applyBodyShading(root);
    return { root, body };
  }

  it('turns the void on at the face eye, pointing out of the hood', () => {
    const { root, body } = rig();
    const frame = fitHoodVoid(root);
    expect(frame).toBeDefined();
    const uniforms = bodyUniformsOf(body.material as THREE.Material);
    expect(uniforms?.uHoodOn.value).toBe(1);
    expect(uniforms?.uHoodAxis.value.z).toBeGreaterThan(0.99);
    expect(uniforms?.uHoodCentre.value.y).toBeCloseTo(0.1);
  });

  it('builds a square frame: up and side lie across the hood', () => {
    const { root } = rig();
    const frame = fitHoodVoid(root);
    if (frame === undefined) throw new Error('expected frame');
    expect(Math.abs(frame.up.dot(frame.axis))).toBeLessThan(1e-6);
    expect(Math.abs(frame.side.dot(frame.axis))).toBeLessThan(1e-6);
    expect(frame.up.y).toBeGreaterThan(0.99);
  });

  it('starts at the configured width, height, depth and lift', () => {
    const uniforms = bodyUniformsOf(createBodyMaterial(null));
    expect(uniforms?.uHoodWidth.value).toBe(HOOD_VOID.width);
    expect(uniforms?.uHoodHeight.value).toBe(HOOD_VOID.height);
    expect(uniforms?.uHoodDepth.value).toBe(HOOD_VOID.depth);
    expect(uniforms?.uHoodLift.value).toBe(HOOD_VOID.lift);
  });

  it('blacks out the lit colour inside the void', () => {
    const shader = compile(createBodyMaterial(null));
    expect(shader.fragmentShader).toContain('outgoingLight *= 1.0 - hoodVoid');
  });
});
