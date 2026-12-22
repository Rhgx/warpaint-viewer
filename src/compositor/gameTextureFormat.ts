// The packed form of a DXT texture, written by tools/build/game-textures.mjs. A part is one Zstandard frame:
//   u8 DXT version (1 or 5), u8 level count, u16 0, u16 width, u16 height, then each level, largest first.
// Within a level the 16-byte blocks are split by kind, which packs far better: all alpha halves (DXT5 only),
// then all color endpoints, then all color indices.
import { ZSTDDecoder } from 'three/examples/jsm/libs/zstddec.module.js';

export interface GameTexture {
  dxt: 1 | 5;
  levels: { data: Uint8Array<ArrayBuffer>; width: number; height: number }[];
}

const HEADER_BYTES = 8;
let decoder: Promise<ZSTDDecoder> | null = null;

function loadDecoder(): Promise<ZSTDDecoder> {
  decoder ??= (async () => {
    const zstd = new ZSTDDecoder();
    await zstd.init();
    return zstd;
  })();
  return decoder;
}

function joinBlocks(planes: Uint32Array, blocks: number, dxt: 1 | 5): Uint8Array<ArrayBuffer> {
  const out = new Uint32Array(planes.length);
  const alphaWords = dxt === 5 ? 2 : 0;
  const stride = alphaWords + 2;
  const endpoints = blocks * alphaWords;
  const indices = endpoints + blocks;
  for (let block = 0, to = 0; block < blocks; block += 1, to += stride) {
    if (alphaWords) {
      out[to] = planes[block * 2];
      out[to + 1] = planes[block * 2 + 1];
    }
    out[to + alphaWords] = planes[endpoints + block];
    out[to + alphaWords + 1] = planes[indices + block];
  }
  return new Uint8Array(out.buffer);
}

export async function decodeGameTextureParts(parts: readonly ArrayBuffer[]): Promise<GameTexture> {
  const zstd = await loadDecoder();
  const texture: GameTexture = { dxt: 1, levels: [] };
  for (const part of parts) {
    const bytes = zstd.decode(new Uint8Array(part));
    const header = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES);
    const dxt = header.getUint8(0);
    if (dxt !== 1 && dxt !== 5) throw new Error('Not a packed game texture.');
    texture.dxt = dxt;
    let width = header.getUint16(4, true);
    let height = header.getUint16(6, true);
    let offset = HEADER_BYTES;
    for (let level = header.getUint8(1); level > 0; level -= 1) {
      const blocks = Math.ceil(width / 4) * Math.ceil(height / 4);
      const size = blocks * (dxt === 5 ? 16 : 8);
      // Copied, so that the words are aligned wherever the decoder put them.
      const planes = new Uint32Array(bytes.slice(offset, offset + size).buffer);
      texture.levels.push({ data: joinBlocks(planes, blocks, dxt), width, height });
      offset += size;
      width = Math.max(1, width >> 1);
      height = Math.max(1, height >> 1);
    }
  }
  return texture;
}
