import { execFileSync } from 'node:child_process';

/** Decode a raw LZMA1 stream to `size` bytes, given its 5-byte properties block (lc/lp/pb byte, dictionary size). */
export function decodeRawLzma(properties, payload, size) {
  const property = properties[0];
  const remainder = Math.floor(property / 9);
  const lc = property % 9;
  const lp = remainder % 5;
  const pb = Math.floor(remainder / 5);
  try {
    return execFileSync('xz', [
      '--format=raw', '--decompress', '--stdout',
      `--lzma1=lc=${lc},lp=${lp},pb=${pb},dict=${properties.readUInt32LE(1)}`,
    ], { input: payload, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: Math.max(size * 2, 16 * 1024 * 1024) });
  } catch (error) {
    // Source writes raw LZMA with no end marker, so xz reports truncated input after a complete
    // output. Accept stdout only when it matches the expected size.
    const output = error.stdout;
    if (output?.length >= size && output.length <= size + 4) return output.subarray(0, size);
    throw new Error(`Unable to decompress LZMA data; xz returned ${output?.length ?? 0}/${size} bytes (${error.message})`);
  }
}
