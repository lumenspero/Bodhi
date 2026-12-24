// Puts Bodhi's palm eye into a rigged long arm (bodhi_arm_k_rig.glb), parented to its palm bone.
// The Blender export (export_arm_clips.py) has no eye, so run this after each arm re-export.
//
// The eyes are kept in assets/work/palm_eyes/palm_eyes.json: per arm, each eye's mesh and its
// matrix relative to the palm bone at rest. The manifest gets an `eyes` list, which also changes
// its hash, so the game reloads the rig instead of a cached copy. Running it again on a rig that
// already has its eye changes nothing.
//
//   node tools/attach_palm_eyes.mjs <k>              add arm k's eye from palm_eyes.json
//   node tools/attach_palm_eyes.mjs <k> --extract    save arm k's eye from its rig into palm_eyes.json
//   node tools/attach_palm_eyes.mjs <k> --static f   add the eye from a static arm GLB (M0.6 layout)
// Options: --rig <glb> --manifest <json> --eyes <json>
/* global process, console, Buffer */ // a Node script
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { MeshoptDecoder } from 'meshoptimizer';

const argv = process.argv.slice(2);
const k = Number(argv[0]);
if (!Number.isInteger(k) || k < 0 || k > 4) {
  console.error(
    'usage: node tools/attach_palm_eyes.mjs <arm 0-4> [--extract | --static f] [--rig f] [--manifest f] [--eyes f]',
  );
  process.exit(2);
}
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const extract = argv.includes('--extract');
const staticPath = opt('static', null);
const eyesPath = opt('eyes', 'assets/work/palm_eyes/palm_eyes.json');
const rigPath = opt('rig', `public/models/bodhi_arm_${k}_rig.glb`);
const manifestPath = opt('manifest', `public/models/bodhi_arm_${k}_rig.json`);

// ---------------------------------------------------------------- GLB io
function readGlb(path) {
  const b = readFileSync(path);
  if (b.readUInt32LE(0) !== 0x46546c67) throw new Error(`${path}: not a GLB`);
  const jsonLen = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + jsonLen).toString('utf8'));
  let bin = Buffer.alloc(0);
  const at = 20 + jsonLen;
  if (at < b.length) {
    const binLen = b.readUInt32LE(at);
    bin = Buffer.from(b.subarray(at + 8, at + 8 + binLen));
  }
  return { json, bin };
}

function pad4(buf, fill) {
  const extra = (4 - (buf.length % 4)) % 4;
  return extra ? Buffer.concat([buf, Buffer.alloc(extra, fill)]) : buf;
}

function writeGlb(path, json, bin) {
  const jsonBuf = pad4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const binBuf = pad4(bin, 0);
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonBuf.length, 0);
  jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binBuf.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  writeFileSync(path, Buffer.concat([header, jh, jsonBuf, bh, binBuf]));
}

// ---------------------------------------------------------------- accessors (meshopt-aware)
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ARRAYS = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};

function viewBytes(glb, viewIndex) {
  const view = glb.json.bufferViews[viewIndex];
  const mo = view.extensions?.EXT_meshopt_compression;
  if (!mo)
    return {
      bytes: glb.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength),
      stride: view.byteStride,
    };
  if (mo.buffer !== 0) throw new Error('meshopt data outside the GLB binary chunk');
  const source = new Uint8Array(
    glb.bin.buffer,
    glb.bin.byteOffset + (mo.byteOffset ?? 0),
    mo.byteLength,
  );
  const out = new Uint8Array(mo.count * mo.byteStride);
  MeshoptDecoder.decodeGltfBuffer(
    out,
    mo.count,
    mo.byteStride,
    source,
    mo.mode,
    mo.filter ?? 'NONE',
  );
  return { bytes: Buffer.from(out.buffer), stride: mo.byteStride };
}

/** Reads an accessor as plain numbers (normalized integers mapped to -1..1 or 0..1). */
function readAccessor(glb, index) {
  const acc = glb.json.accessors[index];
  const n = COMPONENTS[acc.type];
  const Arr = ARRAYS[acc.componentType];
  const { bytes, stride } = viewBytes(glb, acc.bufferView);
  const size = Arr.BYTES_PER_ELEMENT;
  const step = stride ?? n * size;
  const out = new Float64Array(acc.count * n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const get = {
    5120: (o) => dv.getInt8(o),
    5121: (o) => dv.getUint8(o),
    5122: (o) => dv.getInt16(o, true),
    5123: (o) => dv.getUint16(o, true),
    5125: (o) => dv.getUint32(o, true),
    5126: (o) => dv.getFloat32(o, true),
  }[acc.componentType];
  const norm = acc.normalized
    ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[acc.componentType]
    : 1;
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < n; c++) {
      const v = get((acc.byteOffset ?? 0) + i * step + c * size);
      out[i * n + c] = acc.normalized ? Math.max(v / norm, -1) : v;
    }
  }
  return out;
}

// ---------------------------------------------------------------- matrices (column-major, as glTF)
function compose(t = [0, 0, 0], r = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = r;
  const m = [
    1 - 2 * (y * y + z * z),
    2 * (x * y + z * w),
    2 * (x * z - y * w),
    0,
    2 * (x * y - z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z + x * w),
    0,
    2 * (x * z + y * w),
    2 * (y * z - x * w),
    1 - 2 * (x * x + y * y),
    0,
    t[0],
    t[1],
    t[2],
    1,
  ];
  for (let c = 0; c < 3; c++) for (let r2 = 0; r2 < 3; r2++) m[c * 4 + r2] *= s[c];
  return m;
}
const localOf = (node) => node.matrix ?? compose(node.translation, node.rotation, node.scale);
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let i = 0; i < 4; i++) o[c * 4 + r] += a[i * 4 + r] * b[c * 4 + i];
  return o;
}
function invert(m) {
  const inv = new Array(16);
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10,
    b01 = a00 * a12 - a02 * a10,
    b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11,
    b04 = a01 * a13 - a03 * a11,
    b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30,
    b07 = a20 * a32 - a22 * a30,
    b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31,
    b10 = a21 * a33 - a23 * a31,
    b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-20) throw new Error('singular matrix');
  const d = 1 / det;
  inv[0] = (a11 * b11 - a12 * b10 + a13 * b09) * d;
  inv[1] = (a02 * b10 - a01 * b11 - a03 * b09) * d;
  inv[2] = (a31 * b05 - a32 * b04 + a33 * b03) * d;
  inv[3] = (a22 * b04 - a21 * b05 - a23 * b03) * d;
  inv[4] = (a12 * b08 - a10 * b11 - a13 * b07) * d;
  inv[5] = (a00 * b11 - a02 * b08 + a03 * b07) * d;
  inv[6] = (a32 * b02 - a30 * b05 - a33 * b01) * d;
  inv[7] = (a20 * b05 - a22 * b02 + a23 * b01) * d;
  inv[8] = (a10 * b10 - a11 * b08 + a13 * b06) * d;
  inv[9] = (a01 * b08 - a00 * b10 - a03 * b06) * d;
  inv[10] = (a30 * b04 - a31 * b02 + a33 * b00) * d;
  inv[11] = (a21 * b02 - a20 * b04 - a23 * b00) * d;
  inv[12] = (a11 * b07 - a10 * b09 - a12 * b06) * d;
  inv[13] = (a00 * b09 - a01 * b07 + a02 * b06) * d;
  inv[14] = (a31 * b01 - a30 * b03 - a32 * b00) * d;
  inv[15] = (a20 * b03 - a21 * b01 + a22 * b00) * d;
  return inv;
}
/** World matrix of a node at rest (scene roots have no parent). */
function worldOf(json, index) {
  const parent = json.nodes.findIndex((n) => (n.children ?? []).includes(index));
  const local = localOf(json.nodes[index]);
  return parent < 0 ? local : mul(worldOf(json, parent), local);
}
const apply = (m, p) =>
  [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);

// ---------------------------------------------------------------- main
await MeshoptDecoder.ready;
const rig = readGlb(rigPath);
const prefix = `eye_arm_${k}_`;
const palmIndex = rig.json.nodes.findIndex((n) => n.name === 'palm');
if (palmIndex < 0) throw new Error(`${rigPath}: no palm node`);
const palmWorld = worldOf(rig.json, palmIndex);
const round = (values, digits) => Array.from(values, (v) => Number(v.toFixed(digits)));

/** An eye's mesh as plain arrays, from a mesh in a GLB. */
function meshOf(glb, meshIndex) {
  const prim = glb.json.meshes[meshIndex].primitives[0];
  return {
    positions: Array.from(readAccessor(glb, prim.attributes.POSITION)),
    normals:
      prim.attributes.NORMAL !== undefined
        ? Array.from(readAccessor(glb, prim.attributes.NORMAL))
        : null,
    indices: Array.from(readAccessor(glb, prim.indices)),
  };
}

const inRig = rig.json.nodes
  .map((n, i) => (n.name?.startsWith(prefix) && n.mesh !== undefined ? i : -1))
  .filter((i) => i >= 0);

if (extract) {
  // Save the rig's eye(s): mesh plus matrix relative to the palm (the eye is the palm's child).
  if (inRig.length === 0) throw new Error(`${rigPath}: no ${prefix}* eye to extract`);
  const store = existsSync(eyesPath) ? JSON.parse(readFileSync(eyesPath, 'utf8')) : {};
  store[k] = inRig.map((i) => {
    const node = rig.json.nodes[i];
    const parent = rig.json.nodes.findIndex((n) => (n.children ?? []).includes(i));
    if (parent !== palmIndex) throw new Error(`${node.name} is not a child of the palm`);
    const mesh = meshOf(rig, node.mesh);
    return {
      name: node.name,
      matrix: localOf(node),
      positions: round(mesh.positions, 6),
      normals: mesh.normals ? round(mesh.normals, 4) : null,
      indices: mesh.indices,
    };
  });
  writeFileSync(eyesPath, JSON.stringify(store) + '\n');
  console.log(`[eyes] arm ${k}: saved ${store[k].map((e) => e.name).join(', ')} to ${eyesPath}`);
  process.exit(0);
}

if (inRig.length > 0) {
  console.log(`[eyes] arm ${k}: ${rigPath} already has its palm eye; nothing to do`);
  process.exit(0);
}

/** The eyes to add, each with its matrix relative to the palm. */
let eyes;
if (staticPath) {
  const stat = readGlb(staticPath);
  const toPalm = invert(palmWorld);
  eyes = stat.json.nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.name?.startsWith(prefix) && n.mesh !== undefined)
    .map(({ n, i }) => ({
      name: n.name,
      matrix: mul(toPalm, worldOf(stat.json, i)),
      ...meshOf(stat, n.mesh),
    }));
} else {
  if (!existsSync(eyesPath)) throw new Error(`${eyesPath} is missing: no eyes to add`);
  eyes = JSON.parse(readFileSync(eyesPath, 'utf8'))[k] ?? [];
}
if (eyes.length === 0) throw new Error(`no ${prefix}* eye found for arm ${k}`);

const added = [];
let bin = rig.bin;
const appendView = (array, target) => {
  bin = pad4(bin, 0);
  const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  const view = { buffer: 0, byteOffset: bin.length, byteLength: bytes.length, target };
  bin = Buffer.concat([bin, bytes]);
  rig.json.bufferViews.push(view);
  return rig.json.bufferViews.length - 1;
};
const addAccessor = (acc) => {
  rig.json.accessors.push(acc);
  return rig.json.accessors.length - 1;
};

for (const eye of eyes) {
  const positions = Float32Array.from(eye.positions);
  const normals = eye.normals ? Float32Array.from(eye.normals) : null;
  const indices = Uint16Array.from(eye.indices);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let c = 0; c < 3; c++) {
      min[c] = Math.min(min[c], positions[i + c]);
      max[c] = Math.max(max[c], positions[i + c]);
    }
  const count = positions.length / 3;
  const attributes = {
    POSITION: addAccessor({
      bufferView: appendView(positions, 34962),
      componentType: 5126,
      count,
      type: 'VEC3',
      min,
      max,
    }),
  };
  if (normals)
    attributes.NORMAL = addAccessor({
      bufferView: appendView(normals, 34962),
      componentType: 5126,
      count,
      type: 'VEC3',
    });
  const indicesAcc = addAccessor({
    bufferView: appendView(indices, 34963),
    componentType: 5123,
    count: indices.length,
    type: 'SCALAR',
  });
  // A plain placeholder: the game replaces it with the eye shader (applyEyeMaterial).
  rig.json.materials = rig.json.materials ?? [];
  rig.json.materials.push({
    name: `${eye.name}_mat`,
    pbrMetallicRoughness: { baseColorFactor: [0.05, 0.01, 0, 1] },
    emissiveFactor: [1, 0.36, 0.12],
  });
  rig.json.meshes.push({
    name: eye.name,
    primitives: [
      { attributes, indices: indicesAcc, material: rig.json.materials.length - 1, mode: 4 },
    ],
  });
  rig.json.nodes.push({ name: eye.name, mesh: rig.json.meshes.length - 1, matrix: eye.matrix });
  const palm = rig.json.nodes[palmIndex];
  palm.children = [...(palm.children ?? []), rig.json.nodes.length - 1];
  const at = apply(mul(palmWorld, eye.matrix), [0, 0, 0]).map((v) => v.toFixed(4));
  console.log(
    `[eyes] arm ${k}: ${eye.name}, ${count} verts, ${indices.length / 3} tris, at rest (${at.join(', ')})`,
  );
  added.push(eye.name);
}
rig.json.buffers[0].byteLength = pad4(bin, 0).length;
writeGlb(rigPath, rig.json, bin);

const manifestText = readFileSync(manifestPath, 'utf8');
const manifest = JSON.parse(manifestText);
manifest.eyes = added;
const indent = /^\{\n( +)/.exec(manifestText)?.[1].length ?? 0;
writeFileSync(
  manifestPath,
  JSON.stringify(manifest, null, indent || undefined) + (manifestText.endsWith('\n') ? '\n' : ''),
);
console.log(`[eyes] arm ${k}: wrote ${rigPath} and ${manifestPath}`);
