import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { occluderFade } from '../src/fx/occluder-dither';

const cam = new THREE.Vector3(0, 1.5, 0);
const look = new THREE.Vector3(0, 1.5, -10);

describe('occluderFade', () => {
  it('is fully on for a point on the sight line', () => {
    expect(occluderFade(new THREE.Vector3(0, 1.5, -3), cam, look, 0.06)).toBe(1);
  });

  it('is off well away from the sight line', () => {
    expect(occluderFade(new THREE.Vector3(2, 1.5, -3), cam, look, 0.06)).toBe(0);
  });

  it('is off behind the camera and beyond the aim point', () => {
    expect(occluderFade(new THREE.Vector3(0, 1.5, 2), cam, look, 0.06)).toBe(0);
    expect(occluderFade(new THREE.Vector3(0, 1.5, -12), cam, look, 0.06)).toBe(0);
  });

  it('fades smoothly between on and off', () => {
    const edge = occluderFade(new THREE.Vector3(0.1, 1.5, -3), cam, look, 0.06);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
  });
});
