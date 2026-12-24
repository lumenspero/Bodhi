// Adds one animation clip, exported by itself from Blender, to an arm's rig GLB (M3.2).
// Channels are matched to the rig's nodes by name; key times are scaled by `factor` (a clip baked at
// 120 keys a second plays at 24 / 120 of Blender's 24 fps timing: factor 0.2). The rig keeps its
// skeleton, eyes and clips, and is written back meshopt-compressed. A clip of that name already in the
// rig is replaced.
//   node tools/merge_arm_clip.mjs <rig.glb> <clip.glb> <name> <factor> [out.glb]
/* global process, console */ // a Node script
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [, , rigPath, clipPath, name, factorText, outPath = rigPath] = process.argv;
const factor = Number(factorText);
if (!rigPath || !clipPath || !name || !(factor > 0)) {
  console.error(
    'usage: node tools/merge_arm_clip.mjs <rig.glb> <clip.glb> <name> <factor> [out.glb]',
  );
  process.exit(2);
}
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const rig = await io.read(rigPath);
const clip = await io.read(clipPath);
const root = rig.getRoot();
const source = clip
  .getRoot()
  .listAnimations()
  .find((a) => a.getName() === name);
if (!source) throw new Error(`${clipPath}: no animation named ${name}`);
for (const old of root.listAnimations().filter((a) => a.getName() === name)) old.dispose();

const nodes = new Map(root.listNodes().map((n) => [n.getName(), n]));
const buffer = root.listBuffers()[0];
const anim = rig.createAnimation(name);
let channels = 0;
const missing = new Set();
for (const ch of source.listChannels()) {
  const target = nodes.get(ch.getTargetNode()?.getName() ?? '');
  if (!target) {
    missing.add(ch.getTargetNode()?.getName());
    continue;
  }
  const s = ch.getSampler();
  const times = Float32Array.from(s.getInput().getArray(), (t) => t * factor);
  const input = rig.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer);
  const values = s.getOutput();
  const output = rig
    .createAccessor()
    .setType(values.getType())
    .setArray(values.getArray().slice())
    .setNormalized(values.getNormalized())
    .setBuffer(buffer);
  const sampler = rig
    .createAnimationSampler()
    .setInput(input)
    .setOutput(output)
    .setInterpolation(s.getInterpolation());
  anim.addSampler(sampler);
  anim.addChannel(
    rig
      .createAnimationChannel()
      .setTargetNode(target)
      .setTargetPath(ch.getTargetPath())
      .setSampler(sampler),
  );
  channels += 1;
}
if (missing.size > 0) console.warn(`[merge] no node in the rig for: ${[...missing].join(', ')}`);
const times = anim.listSamplers()[0]?.getInput()?.getArray() ?? [];
// Data the replaced clip left behind (accessors nothing uses any more) is dropped.
let dropped = 0;
for (const accessor of root.listAccessors()) {
  if (accessor.listParents().every((parent) => parent === root)) {
    accessor.dispose();
    dropped += 1;
  }
}
if (dropped > 0) console.log(`[merge] dropped ${dropped} unused accessors`);
console.log(
  `[merge] ${name}: ${channels} channels, ${times.length} keys, ${times[times.length - 1]?.toFixed(3)} s -> ${outPath}`,
);
await io.write(outPath, rig);
