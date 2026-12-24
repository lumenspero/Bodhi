import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { gridCell, segmentGap } from '../src/actors/bodhi-laser';

describe('gridCell', () => {
  const yaws = [-90, -45, 0, 45, 90];
  it('finds the cell and the fraction inside it', () => {
    expect(gridCell(yaws, 0)).toEqual([1, 1]);
    const [i, u] = gridCell(yaws, 22.5);
    expect(i).toBe(2);
    expect(u).toBeCloseTo(0.5);
  });
  it('clamps outside the grid', () => {
    expect(gridCell(yaws, -120)).toEqual([0, 0]);
    expect(gridCell(yaws, 180)).toEqual([3, 1]);
  });
});

describe('segmentGap', () => {
  const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
  it('measures crossing and parallel segments', () => {
    expect(segmentGap(v(-1, 0, 0), v(1, 0, 0), v(0, -1, 2), v(0, 1, 2))).toBeCloseTo(2);
    expect(segmentGap(v(0, 0, 0), v(1, 0, 0), v(0, 1, 0), v(1, 1, 0))).toBeCloseTo(1);
  });
  it('uses the end points when the closest points are off the segments', () => {
    expect(segmentGap(v(0, 0, 0), v(1, 0, 0), v(3, 0, 0), v(4, 0, 0))).toBeCloseTo(2);
  });
});
