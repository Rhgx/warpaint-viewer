import type { RecipeNode } from '../compositor/types';
import type { TextureLink } from './textureLink';

export interface WarpaintAssetOverrides {
  revision: number;
  assets: Record<string, WarpaintAssetState>;
}

export type WorkbenchTab = 'files' | 'editor' | 'package' | 'definitions' | 'export';

export interface WearRecipe {
  wearIndex: number;
  recipe: RecipeNode;
}

export interface WarpaintAssetState {
  color?: {
    dataUrl: string;
    fileName: string;
    isTga: boolean;
    hasEmbeddedAlpha: boolean;
    /** Name of the PSD channel read as alpha. */
    alphaName?: string;
    link?: TextureLink;
  };
  alpha?: { dataUrl: string; fileName: string };
  output?: string;
  size?: { width: number; height: number };
}
