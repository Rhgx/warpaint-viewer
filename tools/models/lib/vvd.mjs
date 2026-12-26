// Parser for Source 1 VVD (vertexFileHeader_t v4). Reads the LOD0 vertex array after applying
// the fixup table. Each mstudiovertex_t is 48 bytes; offsets: weight[3] 0, bone[3] 12,
// numbones 15, m_vecPosition 16 (model space, bind pose), m_vecNormal 28, m_vecTexCoord 40.
import fs from 'node:fs';

const VERT_SIZE = 48;

export function parseVVD(path) {
  const b = fs.readFileSync(path);
  const id = b.toString('ascii', 0, 4);
  if (id !== 'IDSV') throw new Error(`${path}: not a VVD (id=${id})`);
  const checksum = b.readInt32LE(8);
  const lod0VertexCount = b.readInt32LE(16);
  const numFixups = b.readInt32LE(48);
  const fixupTableStart = b.readInt32LE(52);
  const vertexDataStart = b.readInt32LE(56);
  // Offset 60 holds tangentDataStart; tangents are not needed here.

  function readVert(globalIndex) {
    const p = vertexDataStart + globalIndex * VERT_SIZE;
    return {
      numbones: b.readUInt8(p + 15),
      pos: [b.readFloatLE(p + 16), b.readFloatLE(p + 20), b.readFloatLE(p + 24)],
      normal: [b.readFloatLE(p + 28), b.readFloatLE(p + 32), b.readFloatLE(p + 36)],
      uv: [b.readFloatLE(p + 40), b.readFloatLE(p + 44)],
    };
  }

  // Every fixup applies at LOD0, in table order.
  const verts = [];
  if (numFixups > 0) {
    for (let i = 0; i < numFixups; i++) {
      const fb = fixupTableStart + i * 12;
      const sourceVertexID = b.readInt32LE(fb + 4);
      const numVertexes = b.readInt32LE(fb + 8);
      for (let v = 0; v < numVertexes; v++) verts.push(readVert(sourceVertexID + v));
    }
  } else {
    for (let i = 0; i < lod0VertexCount; i++) verts.push(readVert(i));
  }

  return { checksum, verts };
}
