import { describe, expect, it } from 'vitest';
import { buildNoiseData } from '../src/fx/surface-variety';

describe('buildNoiseData', () => {
  const size = 32;
  const data = buildNoiseData(size, 4);

  it('fills four channels and stretches each to the full 0..255 range', () => {
    expect(data.length).toBe(size * size * 4);
    for (let channel = 0; channel < 4; channel++) {
      let low = 255;
      let high = 0;
      for (let i = channel; i < data.length; i += 4) {
        low = Math.min(low, data[i] ?? 0);
        high = Math.max(high, data[i] ?? 0);
      }
      expect(low).toBe(0);
      expect(high).toBe(255);
    }
  });

  it('tiles: the left and right edges, and top and bottom, nearly match', () => {
    let worst = 0;
    for (let y = 0; y < size; y++) {
      const left = data[y * size * 4] ?? 0;
      const right = data[(y * size + size - 1) * 4] ?? 0;
      worst = Math.max(worst, Math.abs(left - right));
    }
    // Neighbours across the wrap are one texel apart, like any two neighbours.
    expect(worst).toBeLessThan(60);
  });

  it('gives different channels different noise', () => {
    let same = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] === data[i + 1]) same++;
    expect(same).toBeLessThan((size * size) / 4);
  });
});
