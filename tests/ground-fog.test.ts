import * as THREE from 'three';
import { EffectAttribute } from 'postprocessing';
import { describe, expect, it } from 'vitest';
import { createGroundFog } from '../src/fx/ground-fog';
import { GROUND_FOG, ROOM } from '../src/game/config';

function uniformValue<T>(fog: ReturnType<typeof createGroundFog>, name: string): T {
  return fog.effect.uniforms.get(name)?.value as T;
}

describe('ground fog', () => {
  it('reads the depth buffer, so it can stop at the figure', () => {
    const fog = createGroundFog(new THREE.PerspectiveCamera());
    expect(fog.effect.getAttributes() & EffectAttribute.DEPTH).toBeTruthy();
    fog.dispose();
  });

  it('sits on the floor at the configured height', () => {
    const fog = createGroundFog(new THREE.PerspectiveCamera());
    expect(uniformValue<number>(fog, 'uFloorY')).toBe(ROOM.floorY);
    expect(uniformValue<number>(fog, 'uHeight')).toBe(GROUND_FOG.height);
    fog.dispose();
  });

  it('sets density, clamped at zero, and advances time', () => {
    const fog = createGroundFog(new THREE.PerspectiveCamera());
    fog.setDensity(1.5);
    expect(uniformValue<number>(fog, 'uDensity')).toBe(1.5);
    fog.setDensity(-2);
    expect(uniformValue<number>(fog, 'uDensity')).toBe(0);
    fog.setTime(4.5);
    expect(uniformValue<number>(fog, 'uTime')).toBe(4.5);
    fog.dispose();
  });

  it('sizes its own pass as a share of the render size', () => {
    const fog = createGroundFog(new THREE.PerspectiveCamera());
    fog.effect.setSize(1001, 600);
    const size = uniformValue<THREE.Vector2>(fog, 'uAmountSize');
    expect(size.toArray()).toEqual([
      Math.ceil(1001 * GROUND_FOG.resolution),
      600 * GROUND_FOG.resolution,
    ]);
    fog.setResolution(1);
    expect(size.toArray()).toEqual([1001, 600]);
    fog.setResolution(0); // never below a quarter
    expect(size.toArray()).toEqual([251, 150]);
    fog.dispose();
  });

  it('follows the camera each frame', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(1, 2, 3);
    const fog = createGroundFog(camera);
    fog.effect.update({} as THREE.WebGLRenderer, {} as THREE.WebGLRenderTarget);
    const position = uniformValue<THREE.Vector3>(fog, 'uCamPos');
    expect(position.toArray()).toEqual([1, 2, 3]);
    fog.dispose();
  });
});
