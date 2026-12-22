// Makes the DXT textures that GPUs read as they are, for the texture host.
//   node tools/build/game-textures.mjs <textures folder> <mips folder> <output folder>
//
// Each texture becomes up to three files, so that a paint downloads only the sizes it samples:
//   <name>.0.dxt full size, rebuilt here from the lossless WebP, which holds the exact pixels of the game's DXT.
//   <name>.1.dxt half size and <name>.2.dxt a quarter and below: the game's own, copied from the mips folder,
//   where `npm run update:warpaints` leaves them. A texture with none is not DXT in the game and stays WebP.
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { zstdDecompressSync } from 'node:zlib';

import sharp from 'sharp';

import { packLevels, rebuildDxt } from '../lib/dxt.mjs';

async function make(name, { textures, mips, output }) {
  const half = zstdDecompressSync(await readFile(join(mips, `${name}.1.dxt`)));
  const { data, info: { width, height } } = await sharp(join(textures, `${name}.webp`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (half.readUInt16LE(4) !== width >> 1 || half.readUInt16LE(6) !== height >> 1) throw new Error('Its mips are from another version of the texture.');
  const dxt = half.readUInt8(0);
  await mkdir(dirname(join(output, name)), { recursive: true });
  await writeFile(join(output, `${name}.0.dxt`), packLevels(dxt, [{ width, height, data: rebuildDxt(data, width, height, dxt) }]));
  for (const part of [1, 2]) {
    const file = `${name}.${part}.dxt`;
    if (existsSync(join(mips, file))) await copyFile(join(mips, file), join(output, file));
  }
}

if (isMainThread) {
  const [textures, mips, output] = process.argv.slice(2);
  if (!output) throw new Error('usage: game-textures.mjs <textures folder> <mips folder> <output folder>');
  const all = (await readdir(textures, { recursive: true })).filter((file) => file.endsWith('.webp')).map((file) => file.slice(0, -5));
  const names = all.filter((name) => existsSync(join(mips, `${name}.1.dxt`)));
  if (!names.length) throw new Error(`No mips in ${mips} belong to the textures in ${textures}.`);
  const queue = names.values();
  await Promise.all(Array.from({ length: availableParallelism() }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { textures, mips, output } });
    const next = () => {
      const { value } = queue.next();
      worker.postMessage(value ?? null);
    };
    worker.on('message', next);
    worker.on('error', reject);
    worker.on('exit', resolve);
    next();
  })));
  console.log(`made ${names.length} of ${all.length} textures; the rest are not DXT in the game and stay WebP`);
} else {
  sharp.concurrency(1);
  parentPort.on('message', async (name) => {
    if (name === null) {
      parentPort.close();
      return;
    }
    try {
      await make(name, workerData);
    } catch (cause) {
      throw new Error(`${name}: ${cause.message}`, { cause });
    }
    parentPort.postMessage(null);
  });
}
