import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ArmSmoke, flowAt, type ArmSmokeOptions } from '../src/fx/arm-smoke';

const OPTIONS: ArmSmokeOptions = {
  ratePerAmount: 50,
  maxParticles: 200,
  lifeMin: 1.5,
  lifeMax: 2.5,
  size: 0.05,
  endSize: 0.38,
  speed: 0.04,
  buoyancy: 0.09,
  flow: 0.12,
  flowScale: 3.0,
  colour: 0xc0281e,
  intensity: 1.3,
  opacity: 0.1,
};

/** A small seeded generator, so the particle counts are the same on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

function armAt(x: number): THREE.Group {
  const arm = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  mesh.position.set(x, 0, 0);
  arm.add(mesh);
  arm.updateMatrixWorld(true);
  return arm;
}

/** An arm whose positions are interleaved, as quantized GLBs load. */
function interleavedArm(): THREE.Group {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const source = box.getAttribute('position');
  const data = new Float32Array(source.count * 4);
  for (let i = 0; i < source.count; i += 1) {
    data.set([source.getX(i), source.getY(i), source.getZ(i), 0], i * 4);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(data, 4), 3, 0),
  );
  const arm = new THREE.Group();
  arm.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
  arm.updateMatrixWorld(true);
  return arm;
}

describe('arm smoke', () => {
  it('emits nothing at amount 0', () => {
    const smoke = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    smoke.setAmount(0);
    smoke.update(1);
    expect(smoke.aliveCount).toBe(0);
  });

  it('launches particles at the amount rate', () => {
    const smoke = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    smoke.setAmount(1);
    smoke.update(1);
    expect(smoke.aliveCount).toBe(50);
  });

  it('halves the rate at half the amount, and clamps above 1', () => {
    const half = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    half.setAmount(0.5);
    half.update(1);
    expect(half.aliveCount).toBe(25);
    const over = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    over.setAmount(5);
    over.update(1);
    expect(over.aliveCount).toBe(50);
  });

  it('emits from interleaved (quantized) arm meshes', () => {
    const smoke = new ArmSmoke([interleavedArm()], OPTIONS, seeded(1));
    expect(smoke.sourceCount).toBe(1);
    smoke.setAmount(1);
    smoke.update(1);
    expect(smoke.aliveCount).toBe(50);
  });

  it('skips eye meshes as sources', () => {
    const arm = armAt(0);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(), new THREE.MeshBasicMaterial());
    eye.name = 'eye_arm_0_9';
    arm.add(eye);
    expect(new ArmSmoke([arm], OPTIONS, seeded(1)).sourceCount).toBe(1);
  });

  it('retires particles once their life has run out', () => {
    const smoke = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    smoke.setAmount(1);
    smoke.update(1);
    smoke.setAmount(0);
    smoke.update(5);
    expect(smoke.aliveCount).toBe(0);
  });

  it('scales point size to the viewport', () => {
    const smoke = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    smoke.setViewport(1000, 90);
    const material = smoke.points.material as THREE.ShaderMaterial;
    expect(material.uniforms.uPixelScale?.value).toBeCloseTo(500);
  });

  it('is an additive point cloud that does not write depth', () => {
    const smoke = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    const material = smoke.points.material as THREE.ShaderMaterial;
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(material.blending).toBe(THREE.AdditiveBlending);
    smoke.dispose();
  });

  it('moves neighbouring particles together through the shared flow field', () => {
    const a = flowAt(0.5, 0.5, 0.5, 1, 3, new THREE.Vector3());
    const b = flowAt(0.51, 0.5, 0.5, 1, 3, new THREE.Vector3());
    const far = flowAt(2.5, 1.7, -0.8, 1, 3, new THREE.Vector3());
    expect(a.distanceTo(b)).toBeLessThan(0.1);
    expect(a.distanceTo(far)).toBeGreaterThan(0.1);
  });

  it('leaves alpha to additive blending, so it is applied once, not squared', () => {
    const smoke = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    const material = smoke.points.material as THREE.ShaderMaterial;
    expect(material.fragmentShader).toContain('gl_FragColor = vec4(uColour * uIntensity, a)');
    smoke.dispose();
  });

  it('sets the steam brightness, clamped at zero', () => {
    const smoke = new ArmSmoke([armAt(2)], OPTIONS, seeded(1));
    const material = smoke.points.material as THREE.ShaderMaterial;
    smoke.setBrightness(0.6);
    expect(material.uniforms.uIntensity?.value).toBe(0.6);
    smoke.setBrightness(-1);
    expect(material.uniforms.uIntensity?.value).toBe(0);
    smoke.dispose();
  });
});
