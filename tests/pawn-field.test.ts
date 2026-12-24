import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { PAWN_POWER } from '../src/game/config';
import { copyTexture, PawnField } from '../src/game/pawn-field';

vi.mock('../src/core/assets', () => ({
  loadGltf: () => {
    const scene = new THREE.Group();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    return Promise.resolve({ scene });
  },
}));

describe('pawn textures', () => {
  it('copies a texture without marking its image for another upload', () => {
    const texture = new THREE.Texture();
    texture.needsUpdate = true;
    const { version } = texture.source;
    const copy = copyTexture(texture);
    expect(copy.source).toBe(texture.source);
    expect(copy.source.version).toBe(version);
    expect(copy.version).toBeGreaterThan(0); // 0 would leave the copy blank
    copy.offset.set(0.3, 0.4);
    expect(texture.offset.x).toBe(0);
  });
});

describe('pawns without Bodhi', () => {
  const target = { x: 0, z: 0 };

  /** One pawn, 6 m from the target, already marching. */
  async function marching() {
    const scene = new THREE.Scene();
    const pawns = new PawnField(scene);
    pawns.spawn({ x: 0, z: 6 }, target, 1, 1);
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve));
    const run = (seconds: number): void => {
      for (let t = 0; t < seconds; t += 0.05) pawns.update(0.05, target);
    };
    run(3);
    const eye = scene.getObjectByName('orb_pawn') as THREE.Mesh;
    const skin = eye.parent?.children[0] as THREE.Mesh;
    return {
      pawns,
      run,
      eye,
      light: () => (skin.material as THREE.MeshStandardMaterial).color.g,
      z: () => eye.getWorldPosition(new THREE.Vector3()).z,
      shot: () => {
        const at = eye.getWorldPosition(new THREE.Vector3());
        const from = at.clone().setZ(at.z + 1);
        return pawns.probeArrow(from, at.clone().setZ(at.z - 1));
      },
    };
  }

  it('stand still, dim and shut their eyes until he is back', async () => {
    const { pawns, run, eye, light, z, shot } = await marching();
    const full = light();
    expect(shot()).not.toBeNull();
    pawns.depower();
    expect(shot()).toBeNull();
    run(PAWN_POWER.offSeconds + 0.1);
    const stood = z();
    run(20);
    expect(z()).toBeCloseTo(stood);
    expect(pawns.reachedCount).toBe(0);
    expect(eye.visible).toBe(false);
    expect(light()).toBeCloseTo(full * PAWN_POWER.dim);

    pawns.repower();
    run(PAWN_POWER.onSeconds + 3);
    expect(eye.visible).toBe(true);
    expect(light()).toBeCloseTo(full);
    expect(z()).toBeLessThan(stood - 0.2);
    expect(shot()).not.toBeNull();
  });

  it('drop flat but stay lit when Branch falls', async () => {
    const { pawns, run, eye, light, z } = await marching();
    const full = light();
    run(0.3); // part way through a step
    pawns.halt();
    run(1);
    const stood = z();
    run(5);
    expect(z()).toBeCloseTo(stood);
    expect(eye.parent?.parent?.rotation.z).toBeCloseTo(0);
    expect(eye.visible).toBe(true);
    expect(light()).toBeCloseTo(full);
  });

  it('come up all the way first if they were still rising', async () => {
    const pawns = new PawnField(new THREE.Scene());
    pawns.spawn({ x: 0, z: 6 }, target, 1, 1, () => 0.2); // held under a hand
    await new Promise((resolve) => setTimeout(resolve));
    for (let i = 0; i < 40; i++) pawns.update(0.05, target);
    pawns.depower();
    for (let i = 0; i < 40; i++) pawns.update(0.05, target);
    const views = (pawns as unknown as { views: Array<{ march: { state: string } }> }).views;
    expect(views[0]?.march.state).toBe('marching');
  });
});
