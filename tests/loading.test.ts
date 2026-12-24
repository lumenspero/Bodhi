import { describe, expect, it, vi } from 'vitest';
import { runLoad } from '../src/core/loading';

describe('loading', () => {
  it('fills the bar per asset, and only completes after the prepare step', async () => {
    const seen: number[] = [];
    const prepare = vi.fn(async () => {
      expect(seen.at(-1)).toBeCloseTo(3 / 4);
    });
    await runLoad([Promise.resolve(), Promise.resolve(), Promise.resolve()], prepare, (share) =>
      seen.push(share),
    );
    expect(prepare).toHaveBeenCalledOnce();
    expect(seen).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  it('rejects without preparing when an asset fails', async () => {
    const prepare = vi.fn(async () => undefined);
    await expect(
      runLoad([Promise.resolve(), Promise.reject(new Error('missing'))], prepare, () => undefined),
    ).rejects.toThrow('missing');
    expect(prepare).not.toHaveBeenCalled();
  });
});
