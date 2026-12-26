/**
 * Exact RGBA readback for the export builder. A 2D canvas is premultiplied, which destroys RGB
 * wherever alpha is 0. In a TF2 paint texture RGB and alpha are independent data (a pattern's
 * wear mask, a sticker's spec), so decoding goes through WebGL: an unpremultiplied ImageBitmap,
 * uploaded to a texture that readPixels reads through a framebuffer.
 */

export interface DecodedImage {
  width: number;
  height: number;
  /** Unpremultiplied RGBA, 4 bytes per pixel, first row is the top of the image. */
  pixels: Uint8Array;
}

let cachedContext: WebGL2RenderingContext | null = null;

function readbackContext(): WebGL2RenderingContext {
  // The browser never restores a lost context by itself.
  if (cachedContext && !cachedContext.isContextLost()) return cachedContext;
  const gl = document.createElement('canvas').getContext('webgl2', {
    antialias: false,
    depth: false,
    premultipliedAlpha: false,
  });
  if (!gl) throw new Error('Exporting textures needs WebGL 2, which this browser did not provide.');
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  cachedContext = gl;
  return gl;
}

function readBitmap(
  bitmap: ImageBitmap,
  outputWidth = bitmap.width,
  outputHeight = bitmap.height,
): DecodedImage {
  const gl = readbackContext();
  const { width, height } = bitmap;
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  if (width > maxSize || height > maxSize) {
    throw new Error(`This image is ${width} x ${height}, past the ${maxSize} pixel limit this browser can read back.`);
  }

  const texture = gl.createTexture();
  const source = gl.createFramebuffer();
  const scaledBuffer = gl.createRenderbuffer();
  const scaled = gl.createFramebuffer();
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('The browser could not allocate a readback target for this texture.');
    }

    // Exact export stays 1:1 and unfiltered. Thumbnails downsample on the GPU, which avoids
    // the premultiplied 2D canvas that would erase RGB under the wear alpha.
    if (outputWidth !== width || outputHeight !== height) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, scaledBuffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, outputWidth, outputHeight);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scaled);
      gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, scaledBuffer);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, outputWidth, outputHeight, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scaled);
    }

    const pixels = new Uint8Array(outputWidth * outputHeight * 4);
    gl.readPixels(0, 0, outputWidth, outputHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { width: outputWidth, height: outputHeight, pixels };
  } finally {
    gl.deleteFramebuffer(source);
    gl.deleteFramebuffer(scaled);
    gl.deleteRenderbuffer(scaledBuffer);
    gl.deleteTexture(texture);
  }
}

/**
 * Decodes an image to unpremultiplied top-down RGBA, resampled when a size is given. RGB under
 * alpha 0 is kept either way.
 */
export async function decodeImageExact(blob: Blob, width?: number, height?: number): Promise<DecodedImage> {
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    return readBitmap(bitmap, width, height);
  } finally {
    bitmap.close();
  }
}

/** Reads back a small preview of the image at a URL. */
export async function decodeImageThumbnailExact(url: string, width: number, height: number): Promise<DecodedImage> {
  return decodeImageExact(await (await fetch(url)).blob(), width, height);
}

/** Decodes a package's non-VTF texture. `extension` is one of the image formats a package may hold. */
export async function decodePackageImage(bytes: Uint8Array, extension: string): Promise<DecodedImage> {
  const copy = new Uint8Array(bytes);
  if (extension !== 'tga') {
    return decodeImageExact(new Blob([copy], { type: `image/${extension === 'jpg' ? 'jpeg' : extension}` }));
  }
  const { TGALoader } = await import('three/addons/loaders/TGALoader.js');
  const { data, width, height } = new TGALoader().parse(copy.buffer);
  if (!data || !width || !height) throw new Error('TGA has invalid pixel data.');
  return { width, height, pixels: Uint8Array.from(data) };
}
