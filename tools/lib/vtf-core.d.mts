export interface VTFHeader {
  verMajor: number;
  verMinor: number;
  headerSize: number;
  width: number;
  height: number;
  flags: number;
  frames: number;
  highResFormat: number;
  mipCount: number;
  depth: number;
  faces: number;
  imageDataOffset: number;
  sampling: VTFSamplingMetadata;
}

export interface VTFSamplingMetadata {
  clampS: boolean;
  clampT: boolean;
  pointSample: boolean;
  trilinear: boolean;
  anisotropic: boolean;
  noMip: boolean;
  noLod: boolean;
  /** Transparent past its edges. Wins over the clamp flags. */
  border: boolean;
}

export interface DecodedVTF {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export function parseVTFHeader(bytes: Uint8Array): VTFHeader;
export function decodeVTF(bytes: Uint8Array): DecodedVTF;
export function decodeVTFCubemap(bytes: Uint8Array): DecodedVTF[];
