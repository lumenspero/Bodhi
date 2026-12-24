import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SPECTRAL_DEFAULTS,
  applySpectralArms,
  createSpectralArmMaterial,
  spectralUniformsOf,
} from '../src/fx/spectral-arm';

describe('spectral arm material', () => {
  it('starts from the source maps and uses the default rim and colour', () => {
    const map = new THREE.Texture();
    const normalMap = new THREE.Texture();
    const source = new THREE.MeshStandardMaterial({ map, normalMap, roughness: 0.4 });
    const material = createSpectralArmMaterial(source);

    expect(material.map).toBe(map);
    expect(material.normalMap).toBe(normalMap);
    expect(material.roughness).toBe(0.4);
    expect(material.metalness).toBe(0);

    const uniforms = spectralUniformsOf(material);
    expect(uniforms?.uRimPower.value).toBe(SPECTRAL_DEFAULTS.rimPower);
    expect(uniforms?.uRimStrength.value).toBe(SPECTRAL_DEFAULTS.rimStrength);
    expect(uniforms?.uColour.value.getHex()).toBe(
      new THREE.Color(SPECTRAL_DEFAULTS.colour).getHex(),
    );
  });

  it('works without a source material', () => {
    const material = createSpectralArmMaterial(null);
    expect(material.map).toBeNull();
    expect(material.normalMap).toBeNull();
  });

  it('applies to every mesh under a group', () => {
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    group.add(new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshStandardMaterial()));

    expect(applySpectralArms(group)).toBe(2);
    group.children.forEach((child) => {
      if (!(child instanceof THREE.Mesh)) throw new Error('expected mesh');
      expect(spectralUniformsOf(child.material as THREE.Material)).toBeDefined();
    });
  });

  it('keeps eye meshes on their own material', () => {
    const eyeMaterial = new THREE.MeshStandardMaterial({ emissive: 0xffffff });
    const eye = new THREE.Mesh(new THREE.SphereGeometry(), eyeMaterial);
    eye.name = 'eye_arm_0_9';
    const group = new THREE.Group();
    group.add(eye, new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));

    expect(applySpectralArms(group)).toBe(1);
    expect(eye.material).toBe(eyeMaterial);
    expect(spectralUniformsOf(eyeMaterial)).toBeUndefined();
  });
});
