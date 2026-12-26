// Minimal Source BSP reader for the compiled HDR ambient cubes and world lights.
// Structures follow Source SDK 2013's bspfile.h.

import fs from 'node:fs';

import { decodeRawLzma } from './lzma.mjs';

const LUMP_PLANES = 1;
const LUMP_VISIBILITY = 4;
const LUMP_NODES = 5;
const LUMP_LEAFS = 10;
const LUMP_LEAF_AMBIENT_INDEX_HDR = 51;
const LUMP_LEAF_AMBIENT_LIGHTING_HDR = 55;
const LUMP_WORLDLIGHTS_HDR = 54;

function decompressSourceLzma(data, expectedSize) {
  if (data.toString('ascii', 0, 4) !== 'LZMA') return data;
  const actualSize = data.readUInt32LE(4);
  const compressedSize = data.readUInt32LE(8);
  const output = decodeRawLzma(data.subarray(12, 17), data.subarray(17, 17 + compressedSize), actualSize);
  const targetSize = expectedSize || actualSize;
  if (output.length !== targetSize) throw new Error(`BSP lump decompressed to ${output.length}, expected ${targetSize}`);
  return output;
}

function readLump(bsp, index) {
  const header = 8 + index * 16;
  const offset = bsp.readInt32LE(header);
  const length = bsp.readInt32LE(header + 4);
  const uncompressedSize = bsp.readInt32LE(header + 12);
  return decompressSourceLzma(bsp.subarray(offset, offset + length), uncompressedSize);
}

function findLeaf(position, planes, nodes) {
  let nodeIndex = 0;
  for (let depth = 0; depth < 65536; depth++) {
    const nodeOffset = nodeIndex * 32;
    if (nodeOffset < 0 || nodeOffset + 12 > nodes.length) throw new Error(`Invalid BSP node ${nodeIndex}`);
    const planeIndex = nodes.readInt32LE(nodeOffset);
    const planeOffset = planeIndex * 20;
    const distance = position[0] * planes.readFloatLE(planeOffset)
      + position[1] * planes.readFloatLE(planeOffset + 4)
      + position[2] * planes.readFloatLE(planeOffset + 8)
      - planes.readFloatLE(planeOffset + 12);
    const child = nodes.readInt32LE(nodeOffset + (distance >= 0 ? 4 : 8));
    if (child < 0) return -child - 1;
    nodeIndex = child;
  }
  throw new Error('BSP node traversal exceeded its safety limit');
}

function leafInfo(leaves, leafIndex) {
  const offset = leafIndex * 32;
  if (offset < 0 || offset + 32 > leaves.length) throw new Error(`Invalid BSP leaf ${leafIndex}`);
  return {
    cluster: leaves.readInt16LE(offset + 4),
    mins: [leaves.readInt16LE(offset + 8), leaves.readInt16LE(offset + 10), leaves.readInt16LE(offset + 12)],
    maxs: [leaves.readInt16LE(offset + 14), leaves.readInt16LE(offset + 16), leaves.readInt16LE(offset + 18)],
  };
}

function visibleClusters(visibility, cluster) {
  if (cluster < 0 || visibility.length < 4) return null;
  const clusterCount = visibility.readInt32LE(0);
  if (cluster >= clusterCount || 4 + clusterCount * 8 > visibility.length) return null;
  const sourceOffset = visibility.readInt32LE(4 + cluster * 8);
  if (sourceOffset < 0 || sourceOffset >= visibility.length) return null;

  const bytes = Buffer.alloc(Math.ceil(clusterCount / 8));
  let input = sourceOffset;
  let output = 0;
  while (output < bytes.length && input < visibility.length) {
    const value = visibility[input++];
    if (value !== 0) {
      bytes[output++] = value;
      continue;
    }
    if (input >= visibility.length) break;
    output += visibility[input++];
  }
  return (target) => target === cluster || (
    target >= 0 && target < clusterCount && (bytes[target >> 3] & (1 << (target & 7))) !== 0
  );
}

function decodeRgbExp32(data, offset) {
  const exponent = data.readInt8(offset + 3);
  const scale = 2 ** exponent;
  // ColorRGBExp32ToVector resolves to channel * 2^exponent.
  return [data[offset] * scale, data[offset + 1] * scale, data[offset + 2] * scale];
}

export function sampleBspAmbientCube(bspPath, position) {
  const bsp = fs.readFileSync(bspPath);
  if (bsp.toString('ascii', 0, 4) !== 'VBSP') throw new Error(`Not a Source BSP: ${bspPath}`);
  const planes = readLump(bsp, LUMP_PLANES);
  const nodes = readLump(bsp, LUMP_NODES);
  const leaves = readLump(bsp, LUMP_LEAFS);
  const indices = readLump(bsp, LUMP_LEAF_AMBIENT_INDEX_HDR);
  const samples = readLump(bsp, LUMP_LEAF_AMBIENT_LIGHTING_HDR);

  const requestedLeaf = findLeaf(position, planes, nodes);
  let sampleLeaf = requestedLeaf;
  let sampleCount = 0;
  let firstSample = 0;
  for (let hop = 0; hop < 128; hop++) {
    const indexOffset = sampleLeaf * 4;
    sampleCount = indices.readUInt16LE(indexOffset);
    firstSample = indices.readUInt16LE(indexOffset + 2);
    if (sampleCount > 0) break;
    sampleLeaf = firstSample;
  }
  if (!sampleCount) throw new Error(`No ambient lighting samples for BSP leaf ${requestedLeaf}`);

  const { mins, maxs } = leafInfo(leaves, sampleLeaf);
  const cube = Array.from({ length: 6 }, () => [0, 0, 0]);
  let totalWeight = 0;
  for (let i = 0; i < sampleCount; i++) {
    const offset = (firstSample + i) * 28;
    const samplePosition = [0, 1, 2].map((axis) => mins[axis] + (samples[offset + 24 + axis] / 255) * (maxs[axis] - mins[axis]));
    const distanceSquared = samplePosition.reduce((sum, value, axis) => sum + (value - position[axis]) ** 2, 0);
    const weight = 1 / (distanceSquared + 1);
    totalWeight += weight;
    for (let face = 0; face < 6; face++) {
      const color = decodeRgbExp32(samples, offset + face * 4);
      for (let channel = 0; channel < 3; channel++) cube[face][channel] += color[channel] * weight;
    }
  }
  for (const face of cube) for (let channel = 0; channel < 3; channel++) face[channel] /= totalWeight;

  return {
    source: 'LUMP_LEAF_AMBIENT_LIGHTING_HDR',
    position,
    requestedLeaf,
    sampleLeaf,
    sampleCount,
    // Source order: +X, -X, +Y, -Y, +Z, -Z; already linear RGB.
    cube: cube.map((face) => face.map((value) => Math.round(value * 1e6) / 1e6)),
  };
}

function readBspWorldLights(bsp) {
  const data = readLump(bsp, LUMP_WORLDLIGHTS_HDR);
  const lights = [];
  for (let offset = 0; offset + 88 <= data.length; offset += 88) {
    const vector = (at) => [data.readFloatLE(offset + at), data.readFloatLE(offset + at + 4), data.readFloatLE(offset + at + 8)];
    lights.push({
      origin: vector(0),
      intensity: vector(12),
      normal: vector(24),
      cluster: data.readInt32LE(offset + 36),
      type: data.readInt32LE(offset + 40),
      style: data.readInt32LE(offset + 44),
      stopdot: data.readFloatLE(offset + 48),
      stopdot2: data.readFloatLE(offset + 52),
      exponent: data.readFloatLE(offset + 56),
      radius: data.readFloatLE(offset + 60),
      constantAttenuation: data.readFloatLE(offset + 64),
      linearAttenuation: data.readFloatLE(offset + 68),
      quadraticAttenuation: data.readFloatLE(offset + 72),
      flags: data.readInt32LE(offset + 76),
    });
  }
  return lights;
}

function localLightAtPoint(light, position) {
  // Mirrors LightDesc_t::ComputeNonincidenceLightAtPoints (Source SDK 2013). The surface-normal
  // Lambert term is left to the model shader.
  if ((light.type !== 1 && light.type !== 2) || light.style !== 0 || (light.flags & 1)) return null;
  const delta = light.origin.map((value, axis) => value - position[axis]);
  const distanceSquared = Math.max(1, delta.reduce((sum, value) => sum + value * value, 0));
  if (light.radius && distanceSquared >= light.radius * light.radius) return null;
  const distance = Math.sqrt(distanceSquared);
  const direction = delta.map((value) => value / distance);
  const denominator = light.constantAttenuation
    + light.linearAttenuation * distance
    + light.quadraticAttenuation * distanceSquared;
  if (!(denominator > 0)) return null;

  let coneScale = 1;
  if (light.type === 2) {
    const coneDot = -direction.reduce((sum, value, axis) => sum + value * light.normal[axis], 0);
    if (coneDot <= light.stopdot2) return null;
    const spread = light.stopdot - light.stopdot2;
    coneScale = spread > 1e-10 ? Math.min(1, (coneDot - light.stopdot2) / spread) : 1;
    if (light.exponent !== 0 && light.exponent !== 1) coneScale **= light.exponent;
  }

  const scale = coneScale / denominator;
  const color = light.intensity.map((value) => value * scale);
  const score = Math.max(...color);
  if (!(score > 0)) return null;
  return {
    ...light,
    color: color.map((value) => Math.round(value * 1e6) / 1e6),
    direction: direction.map((value) => Math.round(value * 1e6) / 1e6),
    distance: Math.round(distance * 1000) / 1000,
    score,
  };
}

export function sampleBspLocalLights(bspPath, position, count) {
  const bsp = fs.readFileSync(bspPath);
  if (bsp.toString('ascii', 0, 4) !== 'VBSP') throw new Error(`Not a Source BSP: ${bspPath}`);
  const planes = readLump(bsp, LUMP_PLANES);
  const nodes = readLump(bsp, LUMP_NODES);
  const leaves = readLump(bsp, LUMP_LEAFS);
  const visibility = readLump(bsp, LUMP_VISIBILITY);
  const { cluster } = leafInfo(leaves, findLeaf(position, planes, nodes));
  const isVisible = visibleClusters(visibility, cluster);
  return readBspWorldLights(bsp)
    .filter((light) => !isVisible || isVisible(light.cluster))
    .map((light) => localLightAtPoint(light, position))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map(({ score: _score, ...light }) => light);
}
