import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { warmUp } from '../src/fx/warm-up';

describe('warm-up', () => {
  it('shows every object until it has been drawn once, then hides it', () => {
    const scene = new THREE.Scene();
    const parent = new THREE.Group();
    const mesh = new THREE.Mesh();
    mesh.visible = false; // effects start hidden
    parent.add(mesh);
    const group = warmUp(scene, [parent]);
    expect(group.parent).toBe(scene);
    expect(mesh.visible).toBe(true);
    expect(mesh.frustumCulled).toBe(false);
    (mesh.onAfterRender as () => void)();
    expect(mesh.visible).toBe(false);
  });

  it('leaves the original alone when given a copy', () => {
    const effect = new THREE.Group().add(new THREE.Mesh());
    const [mesh] = effect.children;
    if (mesh) mesh.visible = false;
    warmUp(new THREE.Scene(), [effect.clone()]);
    expect(mesh?.visible).toBe(false);
  });
});
