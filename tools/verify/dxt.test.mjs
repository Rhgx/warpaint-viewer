import assert from 'node:assert/strict';
import { test } from 'vitest';

import { rebuildDxt } from '../lib/dxt.mjs';
import { decodeVTF } from '../lib/vtf-core.mjs';

function vtf(format, width, height, blocks) {
  const head = Buffer.alloc(80);
  head.write('VTF\0', 'latin1');
  head.writeUInt32LE(7, 4);
  head.writeUInt32LE(2, 8);
  head.writeUInt32LE(80, 12);
  head.writeUInt16LE(width, 16);
  head.writeUInt16LE(height, 18);
  head.writeUInt16LE(1, 24);
  head.writeUInt32LE(format, 52);
  head.writeUInt8(1, 56);
  head.writeInt32LE(-1, 57);
  head.writeUInt16LE(1, 63);
  return Buffer.concat([head, blocks]);
}

test('DXT blocks rebuilt from their decoded pixels decode to the same pixels', () => {
  let state = 1;
  const random = () => (state = Math.imul(state, 1103515245) + 12345 >>> 0) >>> 16 & 255;
  for (const [dxt, format, blockBytes] of [[1, 13, 8], [5, 15, 16]]) {
    const blocks = Buffer.from(Array.from({ length: 64 * 64 * blockBytes / 16 }, random));
    const { rgba } = decodeVTF(vtf(format, 64, 64, blocks));
    const rebuilt = rebuildDxt(rgba, 64, 64, dxt);
    assert.deepEqual(decodeVTF(vtf(format, 64, 64, rebuilt)).rgba, rgba);
  }
  assert.throws(() => rebuildDxt(Buffer.from(Array.from({ length: 64 }, random)), 4, 4, 5), /not a decoded DXT/);
});
