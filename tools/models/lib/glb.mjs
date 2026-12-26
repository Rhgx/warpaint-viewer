// Minimal glTF 2.0 binary (GLB) writer and chunk reader. One buffer, one bufferView per accessor.

// Split a GLB into its JSON and BIN chunks. The 12-byte header is not checked; callers do that.
export function readGLB(buf) {
  let json = null;
  let bin;
  let off = 12;
  while (off < buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'JSON') json = JSON.parse(data.toString('utf8'));
    else if (type.startsWith('BIN')) bin = data;
    off += 8 + len;
  }
  return { json, bin };
}

const COMPONENT = {
  FLOAT: 5126,
  UNSIGNED_INT: 5125,
};
const TARGET = { ARRAY_BUFFER: 34962, ELEMENT_ARRAY_BUFFER: 34963 };

function align4(n) {
  return (n + 3) & ~3;
}

// Build a GLB Buffer. primitives: [{ material, positions, normals, uvs, indices }]; materials: [{ name }].
export function buildGLB({ primitives, materials, meta }) {
  const bin = [];       // list of { data: Buffer, byteOffset }
  let binLength = 0;
  const bufferViews = [];
  const accessors = [];

  // Returns the index of the new accessor.
  function pushAccessor(typedArray, target, fields) {
    const data = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    bin.push({ data, byteOffset: binLength });
    bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: data.byteLength, target });
    binLength = align4(binLength + data.byteLength);
    accessors.push({ bufferView: bufferViews.length - 1, ...fields });
    return accessors.length - 1;
  }

  const gltfPrimitives = [];
  for (const p of primitives) {
    const count = p.positions.length / 3;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.positions.length; i += 3) {
      const x = p.positions[i], y = p.positions[i + 1], z = p.positions[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }

    const posAcc = pushAccessor(p.positions, TARGET.ARRAY_BUFFER, {
      componentType: COMPONENT.FLOAT,
      count,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });
    const nrmAcc = pushAccessor(p.normals, TARGET.ARRAY_BUFFER, { componentType: COMPONENT.FLOAT, count, type: 'VEC3' });
    const uvAcc = pushAccessor(p.uvs, TARGET.ARRAY_BUFFER, { componentType: COMPONENT.FLOAT, count, type: 'VEC2' });
    const idxAcc = pushAccessor(p.indices, TARGET.ELEMENT_ARRAY_BUFFER, {
      componentType: COMPONENT.UNSIGNED_INT,
      count: p.indices.length,
      type: 'SCALAR',
    });

    gltfPrimitives.push({
      attributes: { POSITION: posAcc, NORMAL: nrmAcc, TEXCOORD_0: uvAcc },
      indices: idxAcc,
      material: p.material,
      mode: 4, // TRIANGLES
    });
  }

  const gltf = {
    asset: {
      version: '2.0',
      generator: 'mdl2gltf (warpaint-viewer)',
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: meta.name }],
    meshes: [{ primitives: gltfPrimitives, name: meta.name, extras: meta.extras }],
    materials: materials.map((m) => ({ name: m.name })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLength }],
  };

  const binChunk = Buffer.alloc(binLength);
  for (const b of bin) b.data.copy(binChunk, b.byteOffset);

  const jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPadded = Buffer.alloc(align4(jsonBuf.length), 0x20); // pad with spaces
  jsonBuf.copy(jsonPadded);

  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  const totalLength = 12 + 8 + jsonPadded.length + 8 + binChunk.length;
  header.writeUInt32LE(totalLength, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonPadded.length, 0);
  jsonHeader.write('JSON', 4, 'ascii');

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.write('BIN\0', 4, 'ascii');

  return Buffer.concat([header, jsonHeader, jsonPadded, binHeader, binChunk]);
}
