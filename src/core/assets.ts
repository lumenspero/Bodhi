import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { assetUrl } from './asset-url';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

const cache = new Map<string, Promise<GLTF>>();

/** Images already loaded, by their encoded bytes (see `shareImages`). */
const images = new Map<string, THREE.Texture['source']>();

/** The parts of a glTF file that say where a texture's image is stored. */
interface ImageRefs {
  textures?: Array<{ source?: number; extensions?: Record<string, { source?: number }> }>;
  images?: Array<{ bufferView?: number }>;
}

/** A key for an image file: its length and an FNV-1a hash of its bytes. */
export function imageKey(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return `${bytes.length}:${(hash >>> 0).toString(16)}`;
}

/** Points a texture at the image already loaded under `key`, or keeps its own as the shared one. */
export function shareSource(
  texture: THREE.Texture,
  key: string,
  known: Map<string, THREE.Texture['source']>,
): void {
  const shared = known.get(key);
  if (!shared) {
    known.set(key, texture.source);
    return;
  }
  if (shared === texture.source) return;
  (texture.source.data as Partial<ImageBitmap> | null)?.close?.();
  texture.source = shared;
}

/**
 * Several models embed the same images (all five arms, all three pawns). three uploads an image
 * once per `Source`, so giving equal images one source keeps a single copy on the graphics card.
 */
async function shareImages(gltf: GLTF): Promise<GLTF> {
  const { parser } = gltf;
  const json = parser.json as ImageRefs;
  for (const [object, ref] of parser.associations) {
    if (!(object instanceof THREE.Texture) || ref.textures === undefined) continue;
    const texture = json.textures?.[ref.textures];
    const image = texture?.extensions?.EXT_texture_webp?.source ?? texture?.source;
    const view = image === undefined ? undefined : json.images?.[image]?.bufferView;
    if (view === undefined) continue;
    const bytes = (await parser.getDependency('bufferView', view)) as ArrayBuffer;
    shareSource(object, imageKey(new Uint8Array(bytes)), images);
  }
  return gltf;
}

/** Loads a meshopt-compressed GLB from `public/` once per URL. Failed loads are evicted so a retry can succeed. */
export function loadGltf(url: string): Promise<GLTF> {
  const existing = cache.get(url);
  if (existing) {
    return existing;
  }
  const pending = loader.loadAsync(assetUrl(url)).then(shareImages);
  cache.set(url, pending);
  pending.catch(() => cache.delete(url));
  return pending;
}
