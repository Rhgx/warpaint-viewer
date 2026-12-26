import { MAX_DECODED_PIXELS } from '../source/limits';
import { encodeRgbaPng } from '../source/png';

const COLOR_CHANNELS: Record<number, number> = { 1: 1, 3: 3 }; // Grayscale, RGB
const RESOURCE = { alphaNames: 1006, unicodeAlphaNames: 1045, versionInfo: 1057 };
const INCOMPLETE = 'This PSD is incomplete.';

interface PsdLayout {
  width: number;
  height: number;
  channels: number;
  colorChannels: number;
  /** Channel that holds alpha, if any. A saved channel wins over the layers' transparency. */
  alpha: { channel: number; name?: string } | null;
  alphaIsTransparency: boolean;
  compositeOffset: number;
}

async function readBytes(file: Blob, offset: number, length: number): Promise<DataView> {
  const buffer = await file.slice(offset, offset + length).arrayBuffer();
  if (buffer.byteLength < length) throw new Error(INCOMPLETE);
  return new DataView(buffer);
}

function parseResources(view: DataView): Map<number, DataView> {
  const resources = new Map<number, DataView>();
  let offset = 0;
  while (offset + 12 <= view.byteLength) {
    const id = view.getUint16(offset + 4);
    const nameBytes = (view.getUint8(offset + 6) + 2) & ~1;
    const start = offset + 6 + nameBytes + 4;
    const size = start <= view.byteLength ? view.getUint32(start - 4) : 0;
    if (start + size > view.byteLength) throw new Error(INCOMPLETE);
    resources.set(id, new DataView(view.buffer, view.byteOffset + start, size));
    offset = start + size + (size & 1);
  }
  return resources;
}

function alphaNames(resources: Map<number, DataView>): string[] {
  const names: string[] = [];
  const unicode = resources.get(RESOURCE.unicodeAlphaNames);
  const legacy = resources.get(RESOURCE.alphaNames);
  if (unicode) {
    for (let offset = 0; offset + 4 <= unicode.byteLength;) {
      const length = unicode.getUint32(offset);
      const codes = Array.from({ length }, (_, index) => unicode.getUint16(offset + 4 + index * 2));
      names.push(String.fromCharCode(...codes).replace(/\0+$/, ''));
      offset += 4 + length * 2;
    }
  } else if (legacy) {
    const bytes = new Uint8Array(legacy.buffer, legacy.byteOffset, legacy.byteLength);
    for (let offset = 0; offset < bytes.length; offset += bytes[offset] + 1) {
      names.push(String.fromCharCode(...bytes.subarray(offset + 1, offset + 1 + bytes[offset])));
    }
  }
  return names;
}

async function readResources(file: Blob): Promise<{ resources: Map<number, DataView>; end: number }> {
  const colorModeBytes = (await readBytes(file, 26, 4)).getUint32(0);
  const start = 30 + colorModeBytes;
  const length = (await readBytes(file, start, 4)).getUint32(0);
  return { resources: parseResources(await readBytes(file, start + 4, length)), end: start + 4 + length };
}

/** Reads everything but the pixels, skipping over the layers, which can be hundreds of megabytes. */
export async function readPsdLayout(file: Blob): Promise<PsdLayout> {
  const header = await readBytes(file, 0, 26);
  if (header.getUint32(0) !== 0x38425053 || header.getUint16(4) !== 1) throw new Error('This is not a PSD file.');
  const channels = header.getUint16(12);
  const height = header.getUint32(14);
  const width = header.getUint32(18);
  const colorChannels = COLOR_CHANNELS[header.getUint16(24)];
  if (!colorChannels || header.getUint16(22) !== 8) {
    throw new Error('Set the PSD to RGB Color and 8 Bits/Channel under Image > Mode.');
  }
  if (width * height > MAX_DECODED_PIXELS) throw new Error(`PSD dimensions ${width} x ${height} exceed the 16 megapixel import limit.`);

  const { resources, end } = await readResources(file);
  const versionInfo = resources.get(RESOURCE.versionInfo);
  if (versionInfo && versionInfo.getUint8(4) === 0) {
    throw new Error('This PSD has no flattened image. Turn on Maximize PSD Compatibility in Photoshop and save it again.');
  }

  const layerBytes = (await readBytes(file, end, 4)).getUint32(0);
  // A negative layer count means the first extra channel is the transparency of the flattened image.
  const layerInfo = layerBytes >= 6 ? await readBytes(file, end + 4, 6) : null;
  const hasTransparency = layerInfo !== null && layerInfo.getUint32(0) >= 2 && layerInfo.getInt16(4) < 0;
  const savedChannel = colorChannels + (hasTransparency ? 1 : 0);
  const savedCount = channels - savedChannel;
  const names = alphaNames(resources);
  return {
    width,
    height,
    channels,
    colorChannels,
    // Some writers also list the transparency, always first, so saved names are counted from the end.
    alpha: savedCount > 0
      ? { channel: savedChannel, name: names.at(-savedCount) }
      : hasTransparency ? { channel: colorChannels } : null,
    alphaIsTransparency: savedCount <= 0 && hasTransparency,
    compositeOffset: end + 4 + layerBytes,
  };
}

function unpackRow(source: Uint8Array, start: number, end: number, target: Uint8Array, targetStart: number, width: number): void {
  let from = start;
  let to = targetStart;
  const targetEnd = targetStart + width;
  while (from < end && to < targetEnd) {
    const code = source[from++];
    if (code === 128) continue;
    const length = code < 128 ? code + 1 : 257 - code;
    const read = code < 128 ? length : 1;
    if (from + read > end || to + length > targetEnd) throw new Error(INCOMPLETE);
    if (code < 128) target.set(source.subarray(from, from + length), to);
    else target.fill(source[from], to, to + length);
    from += read;
    to += length;
  }
  if (to < targetEnd) throw new Error(INCOMPLETE);
}

/** Reads the flattened image Photoshop stores after the layers, up to the last channel used. */
async function readChannels(file: Blob, layout: PsdLayout): Promise<Uint8Array[]> {
  const { width, height, channels, compositeOffset } = layout;
  const pixels = width * height;
  const used = (layout.alpha?.channel ?? layout.colorChannels - 1) + 1;
  const compression = (await readBytes(file, compositeOffset, 2)).getUint16(0);
  if (compression === 0) {
    const raw = await readBytes(file, compositeOffset + 2, pixels * used);
    return Array.from({ length: used }, (_, channel) => new Uint8Array(raw.buffer, channel * pixels, pixels));
  }
  if (compression !== 1) throw new Error('This PSD uses an unsupported compression.');
  const rowBytes = await readBytes(file, compositeOffset + 2, height * channels * 2);
  let total = 0;
  for (let row = 0; row < height * used; row += 1) total += rowBytes.getUint16(row * 2);
  const packed = new Uint8Array((await readBytes(file, compositeOffset + 2 + rowBytes.byteLength, total)).buffer);
  let offset = 0;
  return Array.from({ length: used }, (_, channel) => {
    const plane = new Uint8Array(pixels);
    for (let y = 0; y < height; y += 1) {
      const end = offset + rowBytes.getUint16((channel * height + y) * 2);
      unpackRow(packed, offset, end, plane, y * width, width);
      offset = end;
    }
    return plane;
  });
}

export async function decodePsdPixels(file: Blob): Promise<{ data: Uint8Array; width: number; height: number }> {
  const layout = await readPsdLayout(file);
  const { width, height, colorChannels, alpha, alphaIsTransparency } = layout;
  const planes = await readChannels(file, layout);
  const data = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const opacity = alpha ? planes[alpha.channel][pixel] : 255;
    for (let channel = 0; channel < 3; channel += 1) {
      const value = planes[colorChannels === 1 ? 0 : channel][pixel];
      // Photoshop blends see-through pixels with white here, which would leave a pale edge around stickers.
      data[pixel * 4 + channel] = alphaIsTransparency && opacity > 0
        ? Math.max(0, Math.round(255 - ((255 - value) * 255) / opacity))
        : value;
    }
    data[pixel * 4 + 3] = opacity;
  }
  return { data, width, height };
}

export async function decodePsd(file: Blob): Promise<ArrayBuffer> {
  const { data, width, height } = await decodePsdPixels(file);
  return encodeRgbaPng(data, width, height);
}
