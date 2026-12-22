// Makes the 512 and 1024 px copies of every shipped texture that the showcase board loads instead of the full files.
//   node tools/build/small-textures.mjs <textures folder> <output folder>
// Writes <output>/textures-512/ and <output>/textures-1024/, lossless.
//
// Each copy holds exactly the pixels Chromium gets by shrinking the full file with
// createImageBitmap(resizeQuality: 'medium'): repeated halving, each step averaging 2x2 pixels and rounding down.
// Textures that already fit, or that halving cannot reach, are copied as they are and shrunk by the browser as before.
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';

import sharp from 'sharp';

const SIZES = [1024, 512];
const [source, output] = process.argv.slice(2);
if (!source || !output) throw new Error('usage: small-textures.mjs <textures folder> <output folder>');

function halve(pixels, size) {
  const half = size / 2;
  const stride = size * 4;
  const out = new Uint8Array(half * half * 4);
  for (let y = 0; y < half; y += 1) {
    for (let x = 0; x < half; x += 1) {
      const from = y * 2 * stride + x * 8;
      const to = (y * half + x) * 4;
      for (let c = from; c < from + 4; c += 1) {
        out[to + c - from] = (pixels[c] + pixels[c + 4] + pixels[c + stride] + pixels[c + stride + 4]) >> 2;
      }
    }
  }
  return out;
}

async function shrink(file) {
  const input = join(source, file);
  const { width, height } = await sharp(input).metadata();
  const halvable = width === height && Number.isInteger(Math.log2(width));
  let pixels = null;
  let size = width;
  for (const target of SIZES) {
    const path = join(output, `textures-${target}`, file);
    await mkdir(dirname(path), { recursive: true });
    if (width <= target || !halvable) {
      await copyFile(input, path);
      continue;
    }
    pixels ??= await sharp(input).ensureAlpha().raw().toBuffer();
    for (; size > target; size /= 2) pixels = halve(pixels, size);
    // `exact` keeps the colors under transparent pixels, which the compositor reads.
    await sharp(pixels, { raw: { width: size, height: size, channels: 4 } }).webp({ lossless: true, exact: true, effort: 4 }).toFile(path);
  }
}

const files = (await readdir(source, { recursive: true })).filter((file) => file.endsWith('.webp'));
const queue = files.values();
await Promise.all(Array.from({ length: availableParallelism() }, async () => {
  for (const file of queue) await shrink(file);
}));
console.log(`shrank ${files.length} textures to ${SIZES.join(' and ')} px`);
