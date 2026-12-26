import { clamp, finite, type StickerPoint } from './stickerGeometry';

/** Screen-only navigation for the 2D sticker editor. Placement stays in normalized UV space, shared with the on-model editor. */
export interface StickerViewport {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

export interface StickerViewportSize {
  readonly width: number;
  readonly height: number;
}

const STICKER_VIEWPORT_MIN_ZOOM = 0.25;
const STICKER_VIEWPORT_MAX_ZOOM = 16;

export const DEFAULT_STICKER_VIEWPORT: StickerViewport = Object.freeze({ zoom: 1, panX: 0, panY: 0 });

export function clampStickerViewportZoom(value: number): number {
  return clamp(finite(value, 1), STICKER_VIEWPORT_MIN_ZOOM, STICKER_VIEWPORT_MAX_ZOOM);
}

/** Keep a zoomed canvas covering the viewport; a zoomed-out canvas is centred. */
function clampStickerViewportPan(
  pan: Pick<StickerViewport, 'panX' | 'panY'>,
  zoom: number,
  size: StickerViewportSize,
): Pick<StickerViewport, 'panX' | 'panY'> {
  const axis = (value: number, length: number) => {
    if (zoom <= 1) return (length - length * zoom) / 2;
    return clamp(value, length * (1 - zoom), 0);
  };
  return { panX: axis(pan.panX, size.width), panY: axis(pan.panY, size.height) };
}

export function normalizeStickerViewport(
  viewport: StickerViewport,
  size: StickerViewportSize,
): StickerViewport {
  const zoom = clampStickerViewportZoom(viewport.zoom);
  return { zoom, ...clampStickerViewportPan(viewport, zoom, size) };
}

/** Convert a viewport-local pixel coordinate back to its unmodified UV point. */
export function stickerViewportPointToUv(
  point: StickerPoint,
  viewport: StickerViewport,
  size: StickerViewportSize,
): StickerPoint {
  const value = normalizeStickerViewport(viewport, size);
  return {
    x: (point.x - value.panX) / (size.width * value.zoom),
    y: (point.y - value.panY) / (size.height * value.zoom),
  };
}

/** Zoom around a pointer, preserving the UV pixel under that pointer. */
export function zoomStickerViewportAt(
  viewport: StickerViewport,
  zoom: number,
  pointer: StickerPoint,
  size: StickerViewportSize,
): StickerViewport {
  const before = normalizeStickerViewport(viewport, size);
  const nextZoom = clampStickerViewportZoom(zoom);
  const scale = nextZoom / before.zoom;
  const pan = {
    panX: pointer.x - (pointer.x - before.panX) * scale,
    panY: pointer.y - (pointer.y - before.panY) * scale,
  };
  return { zoom: nextZoom, ...clampStickerViewportPan(pan, nextZoom, size) };
}
