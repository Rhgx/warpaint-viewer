// Source 1 VTX (.dx90.vtx, version 7) parser. Structs are byte-packed. Returns LOD0 triangles as
// origMeshVertID per (bodypart, model, mesh), in MDL order.
import fs from 'node:fs';

const STRIP_IS_TRISTRIP = 0x02;

// Strip group vertex (Vertex_t), 9 bytes:
//   0: byte boneWeightIndex[3]; 3: byte numBones; 4: uint16 origMeshVertID; 6: byte boneID[3]
const SG_VERT_SIZE = 9;
const SG_SIZE = 25;
const STRIP_SIZE = 27;

export function parseVTX(path) {
  const b = fs.readFileSync(path);
  const checksum = b.readInt32LE(16);
  const numBodyParts = b.readInt32LE(28);
  const bodyPartOffset = b.readInt32LE(32);

  const bodyparts = [];
  for (let bp = 0; bp < numBodyParts; bp++) {
    const bpBase = bodyPartOffset + bp * 8;
    const numModels = b.readInt32LE(bpBase);
    const modelOffset = b.readInt32LE(bpBase + 4);
    const models = [];
    for (let m = 0; m < numModels; m++) {
      const mBase = bpBase + modelOffset + m * 8;
      const lodOffset = b.readInt32LE(mBase + 4);
      const lodBase = mBase + lodOffset; // lod index 0
      const numMeshes = b.readInt32LE(lodBase);
      const meshOffset = b.readInt32LE(lodBase + 4);
      const meshes = [];
      for (let me = 0; me < numMeshes; me++) {
        const meshBase = lodBase + meshOffset + me * 9;
        const numStripGroups = b.readInt32LE(meshBase);
        const sgOffset = b.readInt32LE(meshBase + 4);
        const triangles = []; // flat array of origMeshVertID triples
        for (let sg = 0; sg < numStripGroups; sg++) {
          const sgBase = meshBase + sgOffset + sg * SG_SIZE;
          // numVerts (+0) and numIndices (+8) are not needed; the strips cover them.
          const vertOffset = b.readInt32LE(sgBase + 4);
          const indexOffset = b.readInt32LE(sgBase + 12);
          const numStrips = b.readInt32LE(sgBase + 16);
          const stripOffset = b.readInt32LE(sgBase + 20);

          const idxBase = sgBase + indexOffset;
          const vBase = sgBase + vertOffset;
          const origOf = (sgVertIdx) =>
            b.readUInt16LE(vBase + sgVertIdx * SG_VERT_SIZE + 4);

          for (let s = 0; s < numStrips; s++) {
            const stripBase = sgBase + stripOffset + s * STRIP_SIZE;
            const sNumIndices = b.readInt32LE(stripBase);
            const sIndexOffset = b.readInt32LE(stripBase + 4);
            const sFlags = b.readUInt8(stripBase + 18);

            if (sFlags & STRIP_IS_TRISTRIP) throw new Error(`${path}: triangle strips are not supported`);
            for (let i = 0; i + 2 < sNumIndices; i += 3) {
              const a = b.readUInt16LE(idxBase + (sIndexOffset + i) * 2);
              const b1 = b.readUInt16LE(idxBase + (sIndexOffset + i + 1) * 2);
              const c = b.readUInt16LE(idxBase + (sIndexOffset + i + 2) * 2);
              triangles.push(origOf(a), origOf(b1), origOf(c));
            }
          }
        }
        meshes.push({ triangles });
      }
      models.push({ meshes });
    }
    bodyparts.push({ models });
  }

  return { checksum, bodyparts };
}
