import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { imageKey, shareSource } from '../src/core/assets';

const bitmap = (): { width: number; height: number; close: () => void } => ({
  width: 4,
  height: 4,
  close: vi.fn(),
});

describe('sharing equal images between models', () => {
  it('keys images by content', () => {
    expect(imageKey(new Uint8Array([1, 2, 3]))).toBe(imageKey(new Uint8Array([1, 2, 3])));
    expect(imageKey(new Uint8Array([1, 2, 3]))).not.toBe(imageKey(new Uint8Array([1, 2, 4])));
    expect(imageKey(new Uint8Array([0]))).not.toBe(imageKey(new Uint8Array([0, 0])));
  });

  it('gives the second texture the first one’s source and frees its own copy', () => {
    const known = new Map<string, THREE.Texture['source']>();
    const [first, second] = [bitmap(), bitmap()];
    const a = new THREE.Texture(first as unknown as HTMLImageElement);
    const b = new THREE.Texture(second as unknown as HTMLImageElement);
    shareSource(a, 'k', known);
    shareSource(b, 'k', known);
    expect(b.source).toBe(a.source);
    expect(second.close).toHaveBeenCalledOnce();
    expect(first.close).not.toHaveBeenCalled();
    shareSource(b, 'k', known); // already shared: the image in use must stay open
    expect(first.close).not.toHaveBeenCalled();
  });

  it('keeps different images apart', () => {
    const known = new Map<string, THREE.Texture['source']>();
    const a = new THREE.Texture(bitmap() as unknown as HTMLImageElement);
    const b = new THREE.Texture(bitmap() as unknown as HTMLImageElement);
    shareSource(a, 'k1', known);
    shareSource(b, 'k2', known);
    expect(b.source).not.toBe(a.source);
  });
});
