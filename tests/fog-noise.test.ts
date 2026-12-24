import { describe, expect, it } from 'vitest';
import { buildFogNoise } from '../src/fx/ground-fog';

describe('buildFogNoise', () => {
  const size = 16;
  const data = buildFogNoise(size, 4);

  it('fills a size-cubed volume across most of the byte range', () => {
    expect(data.length).toBe(size * size * size);
    let low = 255;
    let high = 0;
    for (const value of data) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    expect(low).toBeLessThan(40);
    expect(high).toBeGreaterThan(215);
  });

  it('tiles: values on opposite faces are neighbours, not jumps', () => {
    let worst = 0;
    for (let z = 0; z < size; z++) {
      for (let y = 0; y < size; y++) {
        const row = (z * size + y) * size;
        worst = Math.max(worst, Math.abs((data[row] ?? 0) - (data[row + size - 1] ?? 0)));
      }
    }
    expect(worst).toBeLessThan(120);
  });
});
