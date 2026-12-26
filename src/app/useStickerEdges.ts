import { useEffect, useState } from 'react';

import type { DataSource } from '../data/loader';
import type { PaintkitEntry } from '../data/types';
import type { ResolveRecipe } from '../hooks/useComposedPaint';
import { resolveKitRecipes } from '../hooks/useWorkbenchRecipes';
import type { StickerEdgesState } from '../source/contracts';
import type { SourceTextureProvider } from '../source/provider';
import { placedStickerRefs, useStickerEdgeChoice } from '../source/repeatingStickers';

interface UseStickerEdgesOptions {
  data: DataSource | null;
  selectedKit: PaintkitEntry | null;
  resolveRecipe: ResolveRecipe;
  kitHasTeamTextures: boolean;
  sourceProvider: SourceTextureProvider;
  packageMount: number;
}

/** Finds the package stickers TF2 repeats over a weapon, and ends them at their edges if the user asks. */
export function useStickerEdges({
  data,
  selectedKit,
  resolveRecipe,
  kitHasTeamTextures,
  sourceProvider,
  packageMount,
}: UseStickerEdgesOptions): StickerEdgesState | null {
  const saved = useStickerEdgeChoice();
  const scope = `${packageMount}|${selectedKit?.id}`;
  const [found, setFound] = useState<{ scope: string; paths: string[] }>({ scope: '', paths: [] });

  useEffect(() => {
    if (!data || !selectedKit || !sourceProvider.package) return;
    let cancelled = false;
    void (async () => {
      const recipes = await resolveKitRecipes(selectedKit, data, resolveRecipe, kitHasTeamTextures);
      const refs = placedStickerRefs(recipes.map((entry) => entry.recipe)).filter((ref) => {
        // A replacement for a stock sticker that repeats is meant to repeat too.
        const stock = data.manifest.textures?.[ref];
        return !stock || stock.border || (stock.clampS && stock.clampT);
      });
      const paths = await sourceProvider.repeatingPaths(refs);
      if (!cancelled) setFound({ scope, paths });
    })().catch((cause: unknown) => console.warn('[warpaint-viewer] sticker edge check failed:', cause));
    return () => { cancelled = true; };
  }, [data, selectedKit, resolveRecipe, kitHasTeamTextures, sourceProvider, scope]);

  const packageName = sourceProvider.package?.name ?? '';
  const choice = saved.packageName === packageName ? saved.choice : null;
  const repeating = found.scope === scope && found.paths.length > 0;

  useEffect(() => {
    if (choice !== 'end') sourceProvider.endAtEdges(null);
    else if (repeating) sourceProvider.endAtEdges(found.paths);
  }, [choice, repeating, found, sourceProvider]);

  if (!repeating) return null;
  return {
    asked: choice !== null,
    ended: choice === 'end',
    onEndedChange: (ended) => useStickerEdgeChoice.setState({ packageName, choice: ended ? 'end' : 'repeat' }),
  };
}
