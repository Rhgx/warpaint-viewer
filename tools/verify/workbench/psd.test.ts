import assert from 'node:assert/strict';
import { test } from 'vitest';

import { decodePsdPixels, readPsdLayout } from '../../../src/workbench/psd';

const u16 = (value: number) => [(value >> 8) & 255, value & 255];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)];
const resource = (id: number, data: number[]) => [...Buffer.from('8BIM'), ...u16(id), 0, 0, ...u32(data.length), ...data, ...(data.length & 1 ? [0] : [])];
const unicodeName = (name: string) => [...u32(name.length + 1), ...[...name].flatMap((char) => u16(char.charCodeAt(0))), 0, 0];

/** A 2x1 PSD whose planes hold two pixels each. */
function psd({ planes, layerCount, resources = [], packed = false, mode = 3 }: {
  planes: [number, number][];
  layerCount: number;
  resources?: number[];
  packed?: boolean;
  mode?: number;
}): Blob {
  const layers = [...u32(2), ...u16(layerCount & 0xffff)];
  const composite = packed
    // One repeat run where both pixels match, one literal run otherwise.
    ? (() => {
        const rows = planes.map(([a, b]) => (a === b ? [255, a] : [1, a, b]));
        return [...u16(1), ...rows.flatMap((row) => u16(row.length)), ...rows.flat()];
      })()
    : [...u16(0), ...planes.flat()];
  return new Blob([Uint8Array.from([
    ...Buffer.from('8BPS'), ...u16(1), 0, 0, 0, 0, 0, 0, ...u16(planes.length), ...u32(1), ...u32(2), ...u16(8), ...u16(mode),
    ...u32(0),
    ...u32(resources.length), ...resources,
    ...u32(layers.length), ...layers,
    ...composite,
  ])]);
}

const COLOR: [number, number][] = [[10, 20], [30, 30], [50, 60]];

test('a PSD takes alpha from a saved channel first, then from transparency', async () => {
  const names = resource(1045, [...unicodeName('Transparency'), ...unicodeName('Alfa 1')]);
  const both = psd({ planes: [...COLOR, [0, 0], [70, 80]], layerCount: -2, resources: names, packed: true });
  assert.equal((await readPsdLayout(both)).alpha?.name, 'Alfa 1');
  assert.deepEqual([...(await decodePsdPixels(both)).data], [10, 30, 50, 70, 20, 30, 60, 80]);

  const saved = psd({ planes: [...COLOR, [70, 80]], layerCount: 11 });
  assert.deepEqual([...(await decodePsdPixels(saved)).data], [10, 30, 50, 70, 20, 30, 60, 80]);

  // Half-transparent black is stored blended with white, as mid grey.
  const transparent = psd({ planes: [[127, 255], [127, 255], [127, 255], [128, 0]], layerCount: -1 });
  assert.deepEqual([...(await decodePsdPixels(transparent)).data], [0, 0, 0, 128, 255, 255, 255, 0]);

  const opaque = psd({ planes: [[5, 6]], layerCount: 1, mode: 1 });
  assert.equal((await readPsdLayout(opaque)).alpha, null);
  assert.deepEqual([...(await decodePsdPixels(opaque)).data], [5, 5, 5, 255, 6, 6, 6, 255]);
});

test('a PSD without a flattened image, or cut off mid-save, is refused', async () => {
  const unflattened = psd({ planes: COLOR, layerCount: 1, resources: resource(1057, [0, 0, 0, 1, 0]) });
  await assert.rejects(readPsdLayout(unflattened), /Maximize PSD Compatibility/);
  const whole = psd({ planes: COLOR, layerCount: 1 });
  await assert.rejects(decodePsdPixels(whole.slice(0, whole.size - 1)), /incomplete/);
  // The row table is whole, but the last row's bytes were not written yet.
  const packed = psd({ planes: COLOR, layerCount: 1, packed: true });
  await assert.rejects(decodePsdPixels(new Blob([packed.slice(0, packed.size - 3), new Uint8Array(3)])), /incomplete/);
});
