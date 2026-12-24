/**
 * The address of a file in `public/`. Code writes them from the root ('/models/pawn_1.glb'), but the
 * published game sits in a folder (github.io/Bodhi/), so the build's own base goes in front.
 */
export function assetUrl(path: string, base: string = import.meta.env.BASE_URL): string {
  return base + path.replace(/^\//, '');
}
