import { useEffect, useEffectEvent, useMemo, useState } from 'react';

import type { ResolveRecipe } from './useComposedPaint';
import type { DataSource } from '../data/loader';
import type { PaintkitEntry } from '../data/types';
import { collectTextureRefs, defaultFlagsFor, exportPathFor, hasExportPath, resolvePackageTextures } from '../export/plan';
import { isCustomKitId } from '../protodefs/types';
import { sourceTextureIdentity } from '../source/paths';
import type { SourceTextureProvider } from '../source/provider';
import type { ControlsState } from '../viewer/controls';
import { collectSlots } from '../workbench/assetSlots';
import type { WearRecipe, WorkbenchTab } from '../workbench/types';
import type { useCustomDefinitions } from './useCustomDefinitions';

interface UseWorkbenchRecipesOptions {
  workbenchOpen: boolean;
  workbenchTab: WorkbenchTab;
  data: DataSource | null;
  resolveRecipe: ResolveRecipe;
  selectedKit: PaintkitEntry | null;
  state: ControlsState;
  editorDefinitionGeneration: number;
  packageGeneration: number;
  kitHasTeamTextures: boolean;
  retryToken: number;
}

interface LoadedRecipes {
  recipes: WearRecipe[];
  scope: string;
  variant: string;
  complete: boolean;
}

const NO_RECIPES: LoadedRecipes = { recipes: [], scope: '', variant: '', complete: false };

/** Fans recipes out for the open workbench surface and owns the resolved editor recipes. */
export function useWorkbenchRecipes({
  workbenchOpen,
  workbenchTab,
  data,
  resolveRecipe,
  selectedKit,
  state,
  editorDefinitionGeneration,
  packageGeneration,
  kitHasTeamTextures,
  retryToken,
}: UseWorkbenchRecipesOptions) {
  const [loaded, setLoaded] = useState(NO_RECIPES);
  const [settledKey, setSettledKey] = useState('');

  const kitReady = Boolean(data && selectedKit && state.weaponKey && selectedKit.weapons.includes(state.weaponKey));
  const recipeScope = `${selectedKit?.id}|${state.weaponKey}|definition:${editorDefinitionGeneration}|package:${packageGeneration}|team:${kitHasTeamTextures}`;
  const recipeVariant = `${state.team}|${state.wearIndex}`;
  const surfaceLoadsNothing = workbenchTab === 'package' || workbenchTab === 'definitions';
  const completeRecipeMatrix = workbenchTab === 'files' || workbenchTab === 'export';
  const requestKey = `${recipeScope}|${recipeVariant}|${completeRecipeMatrix}|retry:${retryToken}`;
  const cachedRecipesCoverSurface = loaded.scope === recipeScope
    && loaded.recipes.length > 0
    && (loaded.complete || (!completeRecipeMatrix && loaded.variant === recipeVariant));

  const coversSurface = useEffectEvent(() => cachedRecipesCoverSurface);

  // Recipes drop when there is nothing to show, or when a surface that loads none moves to another scope.
  // A closed drawer keeps what it has.
  if (loaded !== NO_RECIPES && (!kitReady || (workbenchOpen && surfaceLoadsNothing && loaded.scope !== recipeScope))) {
    setLoaded(NO_RECIPES);
    setSettledKey('');
  }
  const editorLoading = kitReady && workbenchOpen && !surfaceLoadsNothing && !cachedRecipesCoverSurface && settledKey !== requestKey;

  // Files and Export need every input the paint can use, across wears and teams.
  // Team-aware stages resolve texture_red and texture_blue to different refs, so
  // one team alone drops artwork. Edit needs only the active team and wear.
  useEffect(() => {
    // Workbench-only: paused while the drawer is closed. A surface change refreshes only its own recipes.
    if (!kitReady || !data || !selectedKit || !workbenchOpen || surfaceLoadsNothing || coversSurface()) return;
    let cancelled = false;
    const wearIndexes = completeRecipeMatrix && selectedKit.perWear
      ? data.manifest.wearLevels.map((_, index) => index)
      : [state.wearIndex];
    const teams = completeRecipeMatrix && kitHasTeamTextures
      ? (['red', 'blu'] as const)
      : [state.team];
    void Promise.all(
      teams.flatMap((team) =>
        wearIndexes.map((wearIndex) => resolveRecipe(selectedKit, state.weaponKey, team, wearIndex)
          .then((recipe) => ({ wearIndex, recipe }))),
      ),
    ).then((resolved) => {
      if (cancelled) return;
      const recipes = resolved.flatMap(({ wearIndex, recipe }) => recipe ? [{ wearIndex, recipe }] : []);
      setLoaded({ recipes, scope: recipeScope, variant: recipeVariant, complete: completeRecipeMatrix });
    }).catch((cause: unknown) => {
      if (cancelled) return;
      console.warn('[warpaint-viewer] workbench recipe load failed:', cause);
      // Otherwise the previous paint's recipes would show, and export, as this one's.
      setLoaded(NO_RECIPES);
    }).finally(() => {
      if (!cancelled) setSettledKey(requestKey);
    });
    return () => { cancelled = true; };
  }, [kitReady, workbenchOpen, workbenchTab, data, resolveRecipe, selectedKit, state.weaponKey, state.team, state.wearIndex, editorDefinitionGeneration, packageGeneration, kitHasTeamTextures, recipeScope, recipeVariant, completeRecipeMatrix, requestKey, surfaceLoadsNothing]);

  return { editorLoading, editorRecipes: loaded.recipes };
}

/** A paint's recipes for every weapon, team and wear it has. */
export async function resolveKitRecipes(
  kit: PaintkitEntry,
  data: DataSource,
  resolveRecipe: ResolveRecipe,
  hasTeamTextures: boolean,
): Promise<WearRecipe[]> {
  const wearIndexes = kit.perWear ? data.manifest.wearLevels.map((_, index) => index) : [0];
  const teams = hasTeamTextures ? (['red', 'blu'] as const) : (['red'] as const);
  const recipes = await Promise.all(kit.weapons.flatMap((weapon) => teams.flatMap((team) => (
    wearIndexes.map(async (wearIndex) => {
      const recipe = await resolveRecipe(kit, weapon, team, wearIndex);
      return recipe ? [{ wearIndex, recipe }] : [];
    })
  ))));
  return recipes.flat();
}

interface UseExportDefinitionsOptions {
  data: DataSource | null;
  selectedKit: PaintkitEntry | null;
  resolveRecipe: ResolveRecipe;
  kitHasTeamTextures: boolean;
  exportImportedKitBundle: ReturnType<typeof useCustomDefinitions>['exportKitBundle'];
  sourceProvider: SourceTextureProvider;
  packageGeneration: number;
  editorRecipes: WearRecipe[];
  manualTextureOverrides: Record<string, string>;
}

export function useExportDefinitions({
  data,
  selectedKit,
  resolveRecipe,
  kitHasTeamTextures,
  exportImportedKitBundle,
  sourceProvider,
  packageGeneration,
  editorRecipes,
  manualTextureOverrides,
}: UseExportDefinitionsOptions) {
  // Export needs the paint's own definitions and the package textures it reads.
  // Both load only when an export runs, so opening the tab costs nothing.
  return useMemo(() => {
    // Counts this paint's package-supplied textures from the recipe, so the count is right on open.
    const pkg = sourceProvider.package;
    const refs = collectTextureRefs(editorRecipes.map((entry) => entry.recipe));
    const suppliedFor = (recipes: WearRecipe[]) => {
      const slots = collectSlots(recipes);
      const specularRefs = slots.flatMap((slot) => slot.specularRef ?? []);
      const recipeRefs = collectTextureRefs(recipes.map((entry) => entry.recipe));
      return {
        stickerRefs: new Set([...specularRefs, ...slots.filter((slot) => slot.kind === 'sticker').map((slot) => slot.ref)]),
        supplied: resolvePackageTextures(new Set([...recipeRefs, ...specularRefs]), (ref) => sourceProvider.packagePathFor(ref)),
      };
    };
    const unresolvedTextureRefs = refs.filter((ref) => {
      let identity: string;
      // A path that is not a valid texture reference can never resolve.
      try { identity = sourceTextureIdentity(ref); } catch { return true; }
      if (!identity.startsWith('materials/patterns/')) return false;
      if (manualTextureOverrides[ref]) return false;
      if (sourceProvider.packagePathFor(ref)) return false;
      return !data?.manifest.textures?.[ref];
    });
    return {
      kitId: selectedKit?.id ?? null,
      isImported: selectedKit ? isCustomKitId(selectedKit.id) : false,
      builtInKits: (data?.manifest.paintkits ?? []).map((kit) => ({ defindex: kit.id, name: kit.name })),
      loadKitBundle: async () => (
        selectedKit && isCustomKitId(selectedKit.id) ? exportImportedKitBundle(selectedKit.id) : null
      ),
      packageFiles: async () => {
        if (!pkg) return { files: [], failed: [] };
        // The pack paints every weapon, so it needs the textures of all of them, not only the one shown.
        const everyRecipe = data && selectedKit ? await resolveKitRecipes(selectedKit, data, resolveRecipe, kitHasTeamTextures) : [];
        const { stickerRefs, supplied } = suppliedFor([...editorRecipes, ...everyRecipe]);
        const { collectPackageFiles } = await import('../export/bundle');
        // Hand-replaced files win over the package copy, as in the viewer.
        const replaced = new Set(Object.keys(manualTextureOverrides).filter(hasExportPath).map(exportPathFor));
        return collectPackageFiles(
          supplied.map(({ ref, path }) => ({
            path,
            writeAs: exportPathFor(ref),
            flags: data?.manifest.textures?.[ref] ?? defaultFlagsFor(stickerRefs.has(ref) ? 'sticker' : 'texture'),
          })),
          (path) => pkg.read(path),
          replaced,
        );
      },
      materialFiles: async (overrides: readonly string[]) => {
        if (!pkg) return { files: [], missing: [...overrides], repaired: [], failed: [] };
        const { collectMaterialFiles } = await import('../export/bundle');
        return collectMaterialFiles(
          overrides,
          (path: string) => sourceProvider.packagePathForFile(path),
          (path: string) => pkg.read(path),
        );
      },
      packageFileCount: suppliedFor(editorRecipes).supplied.length,
      packageMounted: Boolean(pkg),
      unresolvedTextureRefs,
    };
    // packageGeneration marks a mount or removal; the provider keeps its identity across both.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [data, selectedKit, resolveRecipe, kitHasTeamTextures, exportImportedKitBundle, sourceProvider, packageGeneration, editorRecipes, manualTextureOverrides]);
}
