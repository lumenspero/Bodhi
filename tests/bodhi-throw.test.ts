import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { solveThrow, yawWeights } from '../src/actors/bodhi-throw';

describe('yawWeights', () => {
  const yaws = [-40, 0, 40];
  it('blends the two clips around the yaw', () => {
    const w = yawWeights(yaws, 10);
    expect(w).toHaveLength(2);
    expect(w[0]?.[0]).toBe(1);
    expect(w[0]?.[1]).toBeCloseTo(0.75);
    expect(w[1]?.[0]).toBe(2);
    expect(w[1]?.[1]).toBeCloseTo(0.25);
  });
  it('clamps outside the grid', () => {
    expect(yawWeights(yaws, -90)).toEqual([[0, 1]]);
    expect(yawWeights(yaws, 70)).toEqual([[2, 1]]);
    expect(yawWeights([5], 30)).toEqual([[0, 1]]);
    expect(yawWeights([], 0)).toEqual([]);
  });
});

describe('solveThrow', () => {
  const g = 9.8;
  const land = (from: THREE.Vector3, v: THREE.Vector3, t: number): THREE.Vector3 =>
    from
      .clone()
      .addScaledVector(v, t)
      .add(new THREE.Vector3(0, -0.5 * g * t * t, 0));

  it('lands on the target after the given flight time', () => {
    const from = new THREE.Vector3(0, 6, 0);
    const to = new THREE.Vector3(3, 1, 15);
    const { velocity, flight } = solveThrow(from, to, g, 1.0, 100);
    expect(flight).toBe(1.0);
    const at = land(from, velocity, flight);
    expect(at.distanceTo(to)).toBeLessThan(1e-9);
  });

  it('flattens the arc to stay under the apex cap and still lands on the target', () => {
    const from = new THREE.Vector3(0, 6, 0);
    const to = new THREE.Vector3(0, 1, 30);
    const free = solveThrow(from, to, g, 2.0, 100);
    const freeApex = from.y + free.velocity.y ** 2 / (2 * g);
    expect(freeApex).toBeGreaterThan(8.3);

    const { velocity, flight } = solveThrow(from, to, g, 2.0, 8.3);
    expect(flight).toBeLessThan(2.0);
    expect(from.y + velocity.y ** 2 / (2 * g)).toBeCloseTo(8.3);
    expect(land(from, velocity, flight).distanceTo(to)).toBeLessThan(1e-9);
  });
});
