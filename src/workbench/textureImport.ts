import { decodeImageExact, decodeImageThumbnailExact } from '../export/decodeImage';
import { createWorkerClient } from '../source/workerClient';
import { decodePsd, readPsdLayout } from './psd';
import { encodeTgaPixels, encodeWithAlphaMask } from './texturePixels';

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'tga', 'vtf', 'psd'];
export const TEXTURE_FILE_ACCEPT = SUPPORTED_EXTENSIONS.map((extension) => `.${extension}`).join(',');

const processInWorker = createWorkerClient<ArrayBuffer>(
  () => new Worker(new URL('./textureProcessing.worker.ts', import.meta.url), { type: 'module' }),
);

function sourceFromPng(png: ArrayBuffer): string {
  return URL.createObjectURL(new Blob([png], { type: 'image/png' }));
}

export function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onerror = () => reject(new Error('The image could not be decoded.'));
    image.onload = () => resolve(image);
    image.src = source;
  });
}

async function decodeTgaOnMainThread(file: File): Promise<ArrayBuffer> {
  const { TGALoader } = await import('three/addons/loaders/TGALoader.js');
  return encodeTgaPixels(new TGALoader().parse(await file.arrayBuffer()));
}

async function decodeTga(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  const png = await processInWorker(
    { kind: 'decode-tga', bytes },
    [bytes],
    () => decodeTgaOnMainThread(file),
  );
  return sourceFromPng(png);
}

async function decodeVtf(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { decodeVtfToPng, VtfDecodeError } = await import('../source/vtfDecode');
  try {
    const decoded = await decodeVtfToPng(bytes);
    return sourceFromPng(decoded.png);
  } catch (cause) {
    const detail =
      cause instanceof Error
        ? cause.message
        : 'The image data could not be decoded.';
    const header = cause instanceof VtfDecodeError ? cause.header : undefined;
    if (detail.startsWith('VTF dimensions '))
      throw new Error(`${file.name}: ${detail}`);
    throw new Error(
      header
        ? `${file.name}: VTF ${header.verMajor}.${header.verMinor}, format ${header.highResFormat}: ${detail}`
        : `${file.name}: ${detail}`,
    );
  }
}

export function fileExtension(file: Pick<File, 'name'>): string {
  return file.name.split('.').pop()?.toLowerCase() ?? '';
}

export const isTextureFileName = (name: string) => SUPPORTED_EXTENSIONS.includes(fileExtension({ name }));

async function readPsd(file: File) {
  const { alpha } = await readPsdLayout(file);
  const png = await processInWorker({ kind: 'decode-psd', file }, [], () => decodePsd(file));
  return {
    dataUrl: sourceFromPng(png),
    fileName: file.name,
    hasEmbeddedAlpha: alpha !== null,
    alphaName: alpha?.name,
  };
}

export async function readTexture(file: File, alphaOnly = false) {
  const extension = fileExtension(file);
  if (
    !SUPPORTED_EXTENSIONS.includes(extension) ||
    (alphaOnly && (extension === 'tga' || extension === 'psd'))
  ) {
    throw new Error(
      alphaOnly
        ? 'Choose a PNG, JPG, or WebP alpha mask.'
        : 'Choose a PNG, JPG, WebP, TGA, VTF, or PSD texture.',
    );
  }
  if (alphaOnly && extension === 'vtf')
    throw new Error(
      'VTF textures contain their own alpha channel and cannot be used as a separate alpha mask.',
    );
  // Exempt from the size limit: only the flattened image is read, never the layers.
  if (extension === 'psd') return readPsd(file);
  if (file.size > MAX_FILE_BYTES)
    throw new Error('Files must be 32 MB or smaller.');
  return {
    dataUrl:
      extension === 'tga'
        ? await decodeTga(file)
        : extension === 'vtf'
          ? await decodeVtf(file)
          // Copied, as the browser stops reading a file once it changes on disk.
          : URL.createObjectURL(new Blob([await file.arrayBuffer()], { type: file.type })),
    fileName: file.name,
    hasEmbeddedAlpha: extension === 'tga' || extension === 'vtf',
  };
}

/** Reads both images through WebGL, since a 2D canvas loses the color wherever alpha is 0. */
export async function mergeAlpha(
  colorUrl: string,
  alphaUrl: string,
): Promise<string> {
  const color = await decodeImageExact(await (await fetch(colorUrl)).blob());
  const { pixels: mask } = await decodeImageThumbnailExact(alphaUrl, color.width, color.height);
  const png = await processInWorker(
    { kind: 'merge-alpha', color, mask },
    [],
    () => encodeWithAlphaMask(color, mask),
  );
  return sourceFromPng(png);
}
