import { describe, expect, it } from 'vitest';
import { assetUrl } from '../src/core/asset-url';

describe('assetUrl', () => {
  it('finds a file from the root, from a folder, or beside the page', () => {
    expect(assetUrl('/models/pawn_1.glb', '/')).toBe('/models/pawn_1.glb');
    expect(assetUrl('/models/pawn_1.glb', '/Bodhi/')).toBe('/Bodhi/models/pawn_1.glb');
    expect(assetUrl('/models/pawn_1.glb', './')).toBe('./models/pawn_1.glb');
  });
});
