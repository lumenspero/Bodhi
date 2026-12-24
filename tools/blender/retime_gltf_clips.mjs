// Retime named animations of a glTF/GLB: scale their key times by a factor (M3.2).
// The Blender exporter times every action at the scene rate (24 fps); the attack clips are baked at
// 120 keys a second, so their times scale by 24 / 120 after export.
//   node tools/blender/retime_gltf_clips.mjs in.glb out.glb factors.json   (factors: {"slam": 0.2, ...})
/* global process, console */ // a Node script
import { readFileSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const [, , inPath, outPath, factorsPath] = process.argv;
const factors = JSON.parse(readFileSync(factorsPath, 'utf8'));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(inPath);
for (const anim of doc.getRoot().listAnimations()) {
  const k = factors[anim.getName()];
  if (k === undefined) continue;
  const done = new Set();
  const mine = new Set(anim.listSamplers());
  for (const sampler of anim.listSamplers()) {
    let input = sampler.getInput();
    if (!input) continue;
    // A time accessor shared with another clip is copied first, so only this clip is retimed.
    const shared = input
      .listParents()
      .some((p) => p.propertyType === 'AnimationSampler' && !mine.has(p));
    if (shared && !done.has(input)) {
      input = input.clone();
      sampler.setInput(input);
    }
    if (done.has(input)) continue;
    done.add(input);
    const arr = input.getArray();
    for (let i = 0; i < arr.length; i++) arr[i] *= k;
    input.setArray(arr);
  }
  console.log(`[retime] ${anim.getName()}: x${k} (${done.size} time accessors)`);
}
await io.write(outPath, doc);
