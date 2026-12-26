import fs from 'node:fs';

import { decodeRawLzma } from './lzma.mjs';

const BSP_LUMP_OFFSET = 8;
const BSP_LUMP_SIZE = 16;
const BSP_PAKFILE_LUMP = 40;
const ZIP_LOCAL_FILE_HEADER = 0x04034b50;
const ZIP_CENTRAL_FILE_HEADER = 0x02014b50;
const ZIP_END_OF_CENTRAL_DIRECTORY = 0x06054b50;

function findEndOfCentralDirectory(data) {
  for (let offset = data.length - 22; offset >= 0; offset--) {
    if (data.readUInt32LE(offset) === ZIP_END_OF_CENTRAL_DIRECTORY) return offset;
  }
  throw new Error('BSP pakfile does not contain a ZIP directory');
}

function parseZipEntries(data) {
  const endOffset = findEndOfCentralDirectory(data);
  const entryCount = data.readUInt16LE(endOffset + 10);
  const directorySize = data.readUInt32LE(endOffset + 12);
  const directoryOffset = data.readUInt32LE(endOffset + 16);
  const directoryEnd = directoryOffset + directorySize;
  if (directoryEnd > data.length) throw new Error('BSP pakfile ZIP directory is truncated');

  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < entryCount; index++) {
    if (offset + 46 > directoryEnd || data.readUInt32LE(offset) !== ZIP_CENTRAL_FILE_HEADER) {
      throw new Error('BSP pakfile ZIP entry is truncated');
    }
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const entryEnd = offset + 46 + nameLength + extraLength + commentLength;
    if (entryEnd > directoryEnd) throw new Error('BSP pakfile ZIP entry metadata is truncated');
    entries.push({
      name: data.toString('utf8', offset + 46, offset + 46 + nameLength),
      compression: data.readUInt16LE(offset + 10),
      compressedSize: data.readUInt32LE(offset + 20),
      uncompressedSize: data.readUInt32LE(offset + 24),
      localOffset: data.readUInt32LE(offset + 42),
    });
    offset = entryEnd;
  }
  return entries;
}

function decompressZipLzma(data, expectedSize) {
  // ZIP method 14 stores a 4-byte LZMA version, 5-byte properties block, then
  // the raw LZMA1 stream.
  if (data.length < 9) throw new Error('BSP pakfile LZMA entry is truncated');
  return decodeRawLzma(data.subarray(4, 9), data.subarray(9), expectedSize);
}

export function readBspPak(bspPath) {
  const bsp = fs.readFileSync(bspPath);
  const lumpOffset = BSP_LUMP_OFFSET + BSP_PAKFILE_LUMP * BSP_LUMP_SIZE;
  const pakOffset = bsp.readInt32LE(lumpOffset);
  const pakLength = bsp.readInt32LE(lumpOffset + 4);
  if (pakOffset <= 0 || pakLength <= 0 || pakOffset + pakLength > bsp.length) {
    throw new Error(`BSP pakfile lump is missing or invalid: ${bspPath}`);
  }
  const data = bsp.subarray(pakOffset, pakOffset + pakLength);
  return { data, entries: parseZipEntries(data) };
}

export function readBspPakEntry(data, entry) {
  if (entry.localOffset + 30 > data.length || data.readUInt32LE(entry.localOffset) !== ZIP_LOCAL_FILE_HEADER) {
    throw new Error(`BSP pakfile local header is invalid: ${entry.name}`);
  }
  const nameLength = data.readUInt16LE(entry.localOffset + 26);
  const extraLength = data.readUInt16LE(entry.localOffset + 28);
  const dataOffset = entry.localOffset + 30 + nameLength + extraLength;
  const dataEnd = dataOffset + entry.compressedSize;
  if (dataEnd > data.length) throw new Error(`BSP pakfile entry is truncated: ${entry.name}`);
  const compressed = data.subarray(dataOffset, dataEnd);
  let result;
  if (entry.compression === 0) result = Buffer.from(compressed);
  else if (entry.compression === 14) result = decompressZipLzma(compressed, entry.uncompressedSize);
  else throw new Error(`Unsupported BSP pakfile compression method ${entry.compression}: ${entry.name}`);
  if (result.length !== entry.uncompressedSize) {
    throw new Error(`BSP pakfile entry size mismatch: ${entry.name}`);
  }
  return result;
}
