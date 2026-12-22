// The packed DXT files that src/compositor/gameTextureFormat.ts describes and reads.
import { zstdCompressSync, constants } from 'node:zlib';

import { parseVTFHeader } from './vtf-core.mjs';

const DXT_VERSION = { 13: 1, 15: 5 };

function splitBlocks(level, dxt) {
  const blockBytes = dxt === 5 ? 16 : 8;
  const blocks = level.length / blockBytes;
  const alphaBytes = blockBytes - 8;
  const out = Buffer.allocUnsafe(level.length);
  const endpoints = blocks * alphaBytes;
  const indices = endpoints + blocks * 4;
  for (let block = 0; block < blocks; block += 1) {
    const from = block * blockBytes;
    level.copy(out, block * alphaBytes, from, from + alphaBytes);
    level.copy(out, endpoints + block * 4, from + alphaBytes, from + alphaBytes + 4);
    level.copy(out, indices + block * 4, from + alphaBytes + 4, from + blockBytes);
  }
  return out;
}

/** Packs consecutive levels, largest first, into one file. */
export function packLevels(dxt, levels) {
  const head = Buffer.alloc(8);
  head.writeUInt8(dxt, 0);
  head.writeUInt8(levels.length, 1);
  head.writeUInt16LE(levels[0].width, 4);
  head.writeUInt16LE(levels[0].height, 6);
  const raw = Buffer.concat([head, ...levels.map((level) => splitBlocks(level.data, dxt))]);
  const frame = zstdCompressSync(raw, { pledgedSrcSize: raw.length, params: { [constants.ZSTD_c_compressionLevel]: 19 } });
  // three's decoder needs the unpacked size, which Node leaves out in some modes.
  if (!(frame[4] & 0xe0)) throw new Error('The packed texture does not state its unpacked size.');
  return frame;
}

/**
 * The game's own mips of a VTF: its half size as part 1, a quarter and below as part 2. The full size is not
 * here because it can be rebuilt from the WebP. Empty when the game does not store the texture as DXT.
 */
export function packMips(vtf) {
  const header = parseVTFHeader(vtf);
  const dxt = DXT_VERSION[header.highResFormat];
  if (!dxt || header.frames !== 1 || header.faces !== 1) return [];
  // A VTF stores its levels smallest first, ending with the full size.
  const levels = [];
  let end = vtf.length;
  for (let mip = 0; mip < header.mipCount; mip += 1) {
    const width = Math.max(1, header.width >> mip);
    const height = Math.max(1, header.height >> mip);
    const start = end - Math.ceil(width / 4) * Math.ceil(height / 4) * (dxt === 5 ? 16 : 8);
    levels.push({ width, height, data: vtf.subarray(start, end) });
    end = start;
  }
  return [levels.slice(1, 2), levels.slice(2)].flatMap((part, index) => (
    part.length ? [{ part: index + 1, data: packLevels(dxt, part) }] : []
  ));
}

// Recovering blocks. decodeVTF rounds every value down, and each channel of a block takes its values from two
// endpoints, so a table from the values seen to a pair of endpoints that gives them recovers a block exactly.
const FOUR_COLORS = 0;
const THREE_COLORS = 1;
const RED_BLUE = [];
const GREEN = [];

/** A lookup key for the value at each palette slot; undefined marks a slot the block does not use. */
const slotKey = (slots) => slots.reduce((key, value) => key * 257 + (value === undefined ? 0 : value + 1), 0);

function endpointTable(bits, mode) {
  const max = (1 << bits) - 1;
  const table = new Map();
  for (let first = 0; first <= max; first += 1) {
    for (let second = 0; second <= max; second += 1) {
      const a = first * 255 / max;
      const b = second * 255 / max;
      const palette = (mode === FOUR_COLORS ? [a, b, (2 * a + b) / 3, (a + 2 * b) / 3] : [a, b, (a + b) / 2, 0]).map(Math.floor);
      for (let used = 1; used < 16; used += 1) {
        const key = slotKey(palette.map((value, slot) => (used >> slot & 1 ? value : undefined)));
        if (!table.has(key)) table.set(key, [first, second]);
      }
    }
  }
  return table;
}

function slotOrders(count) {
  if (!count) return [[]];
  return slotOrders(count - 1).flatMap((order) => [0, 1, 2, 3].filter((slot) => !order.includes(slot)).map((slot) => [...order, slot]));
}
const SLOT_ORDERS = [0, 1, 2, 3, 4].map(slotOrders);

/** Endpoints and a palette slot per color, or null when no block holds exactly these colors (0xBBGGRR). */
function solveColors(colors, mode) {
  RED_BLUE[mode] ??= endpointTable(5, mode);
  GREEN[mode] ??= endpointTable(6, mode);
  for (const slots of SLOT_ORDERS[colors.length]) {
    const [red, green, blue] = [RED_BLUE[mode], GREEN[mode], RED_BLUE[mode]].map((table, channel) => {
      const values = [undefined, undefined, undefined, undefined];
      slots.forEach((slot, index) => { values[slot] = colors[index] >> (channel * 8) & 255; });
      return table.get(slotKey(values));
    });
    if (red && green && blue) {
      const pack = (end) => red[end] << 11 | green[end] << 5 | blue[end];
      return { first: pack(0), second: pack(1), slots };
    }
  }
  return null;
}

/** The order of its endpoints tells a DXT1 block how to read its colors, so they may need swapping. */
function orderEndpoints({ first, second, slots }, mode) {
  if (first === second) return mode === FOUR_COLORS ? { first, second, slots: slots.map(() => 0) } : { first, second, slots };
  if (first > second === (mode === FOUR_COLORS)) return { first, second, slots };
  const swapped = mode === FOUR_COLORS ? [1, 0, 3, 2] : [1, 0, 2, 3];
  return { first: second, second: first, slots: slots.map((slot) => swapped[slot]) };
}

function solveColorBlock(colors, dxt) {
  if (colors.length > 4) return null;
  const four = solveColors(colors, FOUR_COLORS);
  if (four) return dxt === 1 ? orderEndpoints(four, FOUR_COLORS) : four;
  const three = dxt === 1 ? solveColors(colors, THREE_COLORS) : null;
  return three && orderEndpoints(three, THREE_COLORS);
}

function alphaSlots(first, second, alphas) {
  const palette = first > second
    ? [first, second, ...[1, 2, 3, 4, 5, 6].map((step) => Math.floor(((7 - step) * first + step * second) / 7))]
    : [first, second, ...[1, 2, 3, 4].map((step) => Math.floor(((5 - step) * first + step * second) / 5)), 0, 255];
  const slots = alphas.map((alpha) => palette.indexOf(alpha));
  return slots.includes(-1) ? null : { first, second, slots };
}

/** Tries endpoint pairs around the alphas (sorted), closest first. */
function solveAlphas(alphas) {
  const between = alphas.filter((alpha) => alpha > 0 && alpha < 255);
  const low = between[0] ?? 0;
  const high = between.at(-1) ?? 0;
  for (let distance = 0; distance <= 510; distance += 1) {
    for (let above = 0; above <= distance; above += 1) {
      const below = distance - above;
      const top = alphas.at(-1) + above;
      const bottom = alphas[0] - below;
      const solved = (top <= 255 && bottom >= 0 && alphaSlots(top, bottom, alphas))
        || (high + above <= 255 && low - below >= 0 && alphaSlots(low - below, high + above, alphas));
      if (solved) return solved;
    }
  }
  return null;
}

/** Rebuilds DXT blocks that decode to exactly these RGBA pixels; throws when the pixels never came from DXT. */
export function rebuildDxt(pixels, width, height, dxt) {
  if (width % 4 || height % 4) throw new Error(`Cannot rebuild a ${width} x ${height} texture.`);
  const blockBytes = dxt === 5 ? 16 : 8;
  const out = Buffer.alloc(width * height / 16 * blockBytes);
  const colorBlocks = new Map();
  const alphaBlocks = new Map();
  const solve = (known, values, solver) => {
    const unique = [...new Set(values)].sort((a, b) => a - b);
    const key = unique.join();
    let entry = known.get(key);
    if (entry === undefined) {
      const solved = solver(unique);
      if (!solved) throw new Error('These pixels are not a decoded DXT texture.');
      entry = { ...solved, slotOf: new Map(unique.map((value, index) => [value, solved.slots[index]])) };
      known.set(key, entry);
    }
    return entry;
  };
  const colors = new Array(16);
  const alphas = new Array(16);
  let to = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      for (let index = 0; index < 16; index += 1) {
        const from = ((y + (index >> 2)) * width + x + (index & 3)) * 4;
        colors[index] = pixels[from] | pixels[from + 1] << 8 | pixels[from + 2] << 16;
        alphas[index] = pixels[from + 3];
      }
      if (dxt === 5) {
        const block = solve(alphaBlocks, alphas, solveAlphas);
        out[to] = block.first;
        out[to + 1] = block.second;
        for (let half = 0; half < 2; half += 1) {
          let bits = 0;
          for (let index = 0; index < 8; index += 1) bits |= block.slotOf.get(alphas[half * 8 + index]) << (index * 3);
          out.writeUIntLE(bits, to + 2 + half * 3, 3);
        }
        to += 8;
      } else if (alphas.some((alpha) => alpha !== 255)) {
        throw new Error('A DXT1 texture has no alpha.');
      }
      const block = solve(colorBlocks, colors, (unique) => solveColorBlock(unique, dxt));
      out.writeUInt16LE(block.first, to);
      out.writeUInt16LE(block.second, to + 2);
      let bits = 0;
      for (let index = 0; index < 16; index += 1) bits |= block.slotOf.get(colors[index]) << (index * 2);
      out.writeUInt32LE(bits >>> 0, to + 4);
      to += 8;
    }
  }
  return out;
}
