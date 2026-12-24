/**
 * Waits for every asset, then runs `prepare` (the first, slow draws), reporting progress from 0 to
 * 1 on the way. Each asset is one share of the bar and `prepare` is the last, so the bar is full
 * only when the game can be shown. Rejects if an asset or `prepare` fails.
 */
export async function runLoad(
  assets: readonly Promise<unknown>[],
  prepare: () => Promise<void>,
  onProgress: (share: number) => void,
): Promise<void> {
  const total = assets.length + 1;
  let done = 0;
  onProgress(0);
  await Promise.all(
    assets.map(async (asset) => {
      await asset;
      done += 1;
      onProgress(done / total);
    }),
  );
  await prepare();
  onProgress(1);
}

/** Resolves after `count` more frames have been drawn. */
export async function nextFrames(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}
