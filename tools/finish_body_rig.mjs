// Finishes Bodhi's rigged body for the game (M3 body hurt): the Blender export bakes the body's node
// transform into its vertices, but the body shader reads raw vertex heights in the mesh's own units
// (GAZE.neckLow / neckHigh). So the vertices go back into those units and the mesh node gets the
// transform again (three.js skins relative to the mesh's own world matrix at bind time, so the skin
// is unchanged). Then the clips are retimed (dense keys: x factor) and the file meshopt-compressed.
//   node tools/finish_body_rig.mjs <raw.glb> <reference body.glb> <factor> <out.glb>
/* global process, console */ // a Node script
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [, , rawPath, refPath, factorText, outPath] = process.argv;
const factor = Number(factorText);
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(rawPath);
const ref = await io.read(refPath);
const refNode = ref
  .getRoot()
  .listNodes()
  .find((n) => n.getName() === 'bodhi_body');
const T = refNode.getTranslation();
const S = refNode.getScale();
const mesh = doc
  .getRoot()
  .listNodes()
  .find((n) => n.getName() === 'bodhi_body' && n.getSkin());
if (!mesh) throw new Error('no skinned bodhi_body node');
let ymin = Infinity;
let ymax = -Infinity;
for (const prim of mesh.getMesh().listPrimitives()) {
  const pos = prim.getAttribute('POSITION');
  const a = pos.getArray().slice();
  for (let i = 0; i < a.length; i += 3) {
    for (let c = 0; c < 3; c++) a[i + c] = (a[i + c] - T[c]) / S[c];
    ymin = Math.min(ymin, a[i + 1]);
    ymax = Math.max(ymax, a[i + 1]);
  }
  pos.setArray(a);
}
mesh.setTranslation(T).setScale(S);
console.log(
  `[body] vertices back in mesh units: y ${ymin.toFixed(3)}..${ymax.toFixed(3)}; node T ${T.map((v) => v.toFixed(4))} S ${S[0].toFixed(4)}`,
);
for (const anim of doc.getRoot().listAnimations()) {
  const done = new Set();
  for (const s of anim.listSamplers()) {
    const input = s.getInput();
    if (!input || done.has(input)) continue;
    done.add(input);
    input.setArray(input.getArray().map((t) => t * factor));
  }
  const times = anim.listSamplers()[0].getInput().getArray();
  console.log(
    `[body] ${anim.getName()}: retimed x${factor}, ends at ${times[times.length - 1].toFixed(3)} s`,
  );
}
doc
  .createExtension(EXTMeshoptCompression)
  .setRequired(true)
  .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
await io.write(outPath, doc);
console.log(`[body] wrote ${outPath}`);
