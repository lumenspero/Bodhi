// Makes a lighter copy of a static scenery GLB (one mesh, float attributes, as exported by
// tools/blender/decimate_entrance.py). Keeps normals and texture seams; textures are copied as is.
//
//   node tools/simplify_model.mjs --in <full.glb> --out <light.glb> --ratio 0.5
//
// Always start from the full-detail file, never from an earlier result. Shipped models:
//   metal_backdrop 0.5, entrance 0.5, dragon_bell 0.3 (sources were not kept)
/* global process, console, Buffer */ // a Node script
import { readFileSync, writeFileSync } from 'node:fs';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const opt = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const input = opt('in');
const output = opt('out');
const ratio = Number(opt('ratio'));
if (!input || !output || input === output || !(ratio > 0 && ratio < 1)) {
  console.error('usage: node tools/simplify_model.mjs --in <glb> --out <other glb> --ratio <0-1>');
  process.exit(2);
}

const FLOAT = 5126;
const UINT16 = 5123;
const UINT32 = 5125;

const file = readFileSync(input);
if (file.readUInt32LE(0) !== 0x46546c67) throw new Error(`${input}: not a GLB`);
const jsonLength = file.readUInt32LE(12);
const json = JSON.parse(file.subarray(20, 20 + jsonLength).toString('utf8'));
const binStart = 28 + jsonLength;
const bin = file.subarray(binStart, binStart + file.readUInt32LE(20 + jsonLength));

const primitives = json.meshes.flatMap((mesh) => mesh.primitives);
if (primitives.length !== 1) throw new Error('expected one mesh with one material');
const [primitive] = primitives;

/** Copies an accessor's tightly packed values. */
function read(index, type) {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const width = { SCALAR: 1, VEC2: 2, VEC3: 3 }[accessor.type];
  if (view.byteStride !== undefined && view.byteStride !== width * type.BYTES_PER_ELEMENT)
    throw new Error('interleaved attributes are not supported');
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const bytes = bin.subarray(start, start + accessor.count * width * type.BYTES_PER_ELEMENT);
  return new type(Uint8Array.from(bytes).buffer);
}

const { POSITION, NORMAL, TEXCOORD_0, ...others } = primitive.attributes;
if (Object.keys(others).length > 0)
  throw new Error(`unexpected attributes: ${Object.keys(others)}`);
for (const index of [POSITION, NORMAL, TEXCOORD_0])
  if (json.accessors[index]?.componentType !== FLOAT) throw new Error('expected float attributes');
const position = read(POSITION, Float32Array);
const normal = read(NORMAL, Float32Array);
const uv = read(TEXCOORD_0, Float32Array);
const indexType = json.accessors[primitive.indices].componentType;
const indices = Uint32Array.from(
  read(primitive.indices, indexType === UINT32 ? Uint32Array : Uint16Array),
);

// Normals and texture coordinates count towards the error, so creases and seams survive.
const count = position.length / 3;
const attributes = new Float32Array(count * 5);
for (let i = 0; i < count; i++) {
  attributes.set(normal.subarray(i * 3, i * 3 + 3), i * 5);
  attributes.set(uv.subarray(i * 2, i * 2 + 2), i * 5 + 3);
}
await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready]);
const target = Math.floor((indices.length * ratio) / 3) * 3;
const [kept, error] = MeshoptSimplifier.simplifyWithAttributes(
  ...[indices, position, 3, attributes, 5, [0.5, 0.5, 0.5, 1, 1], null, target, 1, []],
);

// Orders triangles and vertices for the GPU's caches, and drops vertices no longer used.
const light = Uint32Array.from(kept);
const [remap, vertices] = MeshoptEncoder.reorderMesh(light, true, false);
const pick = (source, width) => {
  const out = new Float32Array(vertices * width);
  remap.forEach((to, from) => {
    if (to < vertices) out.set(source.subarray(from * width, (from + 1) * width), to * width);
  });
  return out;
};
const small = vertices < 65535;
const replacements = new Map([
  [POSITION, pick(position, 3)],
  [NORMAL, pick(normal, 3)],
  [TEXCOORD_0, pick(uv, 2)],
  [primitive.indices, small ? Uint16Array.from(light) : light],
]);
const viewData = new Map();
for (const [index, data] of replacements) {
  const accessor = json.accessors[index];
  accessor.count = index === primitive.indices ? data.length : vertices;
  delete accessor.byteOffset;
  viewData.set(accessor.bufferView, data);
}
json.accessors[primitive.indices].componentType = small ? UINT16 : UINT32;
const moved = replacements.get(POSITION);
for (const [key, pickOne] of [
  ['min', Math.min],
  ['max', Math.max],
])
  json.accessors[POSITION][key] = [0, 1, 2].map((axis) => {
    let value = moved[axis];
    for (let i = axis; i < moved.length; i += 3) value = pickOne(value, moved[i]);
    return value;
  });

const pad = (buffer, fill) =>
  Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4, fill)]);
const chunks = [];
let offset = 0;
json.bufferViews.forEach((view, index) => {
  const data = viewData.get(index);
  const start = view.byteOffset ?? 0;
  const bytes = data
    ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    : bin.subarray(start, start + view.byteLength);
  view.byteOffset = offset;
  view.byteLength = bytes.length;
  const padded = pad(bytes, 0);
  chunks.push(padded);
  offset += padded.length;
});
json.buffers[0].byteLength = offset;

const jsonChunk = pad(Buffer.from(JSON.stringify(json)), ' ');
const header = Buffer.alloc(20);
[0x46546c67, 2, 28 + jsonChunk.length + offset, jsonChunk.length, 0x4e4f534a].forEach((v, i) =>
  header.writeUInt32LE(v, i * 4),
);
const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(offset, 0);
binHeader.writeUInt32LE(0x004e4942, 4);
const result = Buffer.concat([header, jsonChunk, binHeader, ...chunks]);
writeFileSync(output, result);

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
console.log(
  `${output}: ${indices.length / 3} -> ${light.length / 3} triangles, ${count} -> ${vertices} vertices, ` +
    `${mb(file.length)} -> ${mb(result.length)}, error ${(error * 100).toFixed(2)}% of its size`,
);
