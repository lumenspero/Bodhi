import { describe, expect, it } from 'vitest';
import { armUrls, slamNexusAt, textHash } from '../src/actors/bodhi-arm-rig';

describe('bodhi arm rig helpers', () => {
  it('names each arm file and its manifest', () => {
    expect(armUrls(3)).toEqual({
      glb: '/models/bodhi_arm_3_rig.glb',
      manifest: '/models/bodhi_arm_3_rig.json',
    });
  });

  it('samples the nexus curve by time (frame F at F / fps), clamped to its ends', () => {
    const curve = [0.4, 0.4, 0.6, 1.0];
    expect(slamNexusAt(curve, 24, 0, 0.4)).toBeCloseTo(0.4);
    // frame F is at F / fps: 3.5 / 24 s is halfway between curve[2] (frame 3) and curve[3] (frame 4)
    expect(slamNexusAt(curve, 24, 3.5 / 24, 0.4)).toBeCloseTo(0.8);
    expect(slamNexusAt(curve, 24, 10, 0.4)).toBeCloseTo(1.0);
    expect(slamNexusAt([], 24, 1, 0.4)).toBeCloseTo(0.4);
  });
});

describe('textHash', () => {
  it('is stable for the same text and changes with it', () => {
    expect(textHash('{"arm":4}')).toBe(textHash('{"arm":4}'));
    expect(textHash('{"arm":4}')).not.toBe(textHash('{"arm":0}'));
    expect(textHash('')).toMatch(/^[0-9a-z]+$/);
  });
});
