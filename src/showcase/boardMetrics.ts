import type { BoardBackground, GridSize } from './showcaseTypes';

// Board size and grid cell sizes, shared by the board and its layout code.
export const BOARD_WIDTH = 200;
export const BOARD_HEIGHT = 112;
export const FRAME_SIDE = 7;
/** The middle of the board a logo layout leaves free. */
export const LOGO_SPACE = { width: 40, height: 46 };
export const GRID_CELL: Record<GridSize, number> = { fine: 1.25, normal: 2.5, coarse: 5 };

/** The height of an exported board of this width, frame included. */
export function exportHeight(width: number, background: BoardBackground): number {
  const frame = background === 'framed' ? FRAME_SIDE * 2 : 0;
  return Math.round(width * (BOARD_HEIGHT + frame) / (BOARD_WIDTH + frame));
}
