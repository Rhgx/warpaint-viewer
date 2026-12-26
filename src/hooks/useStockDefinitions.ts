import { useCallback, useEffect, useRef, useState } from 'react';
import type { Manifest, Team } from '../data/types';
import type { RecipeNode } from '../compositor/types';
import type {
  EditedKit,
  ProtoDefKitBundle,
  ProtoDefKitMessages,
  ProtoDefKitWeaponSlot,
  ProtoDefRecipeWithProvenance,
  ProtoDefSource,
} from '../protodefs/types';
import { topLevelMessages } from '../editor/kitBundle';
import { loadSnapshotContainer } from '../export/snapshot';
import { loadBaseProtoDefs, loadItemDefinitionMap } from '../data/loader';
import { openKitPreviewSource, releaseKitPreviewSource } from './kitPreview';

/** Lazily exposes the shipped stock proto_defs container to the editor; normal viewing never decodes it. */
export function useStockDefinitions(manifest: Manifest | null, getAssetUrl: (rel: string) => string | null) {
  const sourcePromiseRef = useRef<Promise<ProtoDefSource> | null>(null);
  const editedRef = useRef<EditedKit | null>(null);
  const editOperationRef = useRef(0);
  const [editGeneration, setEditGeneration] = useState(0);

  const openSource = useCallback(async () => {
    if (sourcePromiseRef.current) return sourcePromiseRef.current;
    const pending = (async () => {
      const [{ createProtoDefSource }, bytes, weaponsByItemDef] = await Promise.all([
        import('../protodefs/client'),
        loadSnapshotContainer(),
        loadItemDefinitionMap(getAssetUrl('item-defs.json')),
      ]);
      const source = createProtoDefSource();
      try {
        await source.open(bytes, {
          weaponsByItemDef,
          builtInIds: manifest?.paintkits.map((kit) => kit.id) ?? [],
        });
        return source;
      } catch (cause) {
        source.dispose();
        throw cause;
      }
    })();
    sourcePromiseRef.current = pending;
    pending.catch(() => { sourcePromiseRef.current = null; });
    return pending;
  }, [getAssetUrl, manifest]);

  const exportKitBundle = useCallback(async (kitId: number): Promise<ProtoDefKitBundle | null> => {
    if (editedRef.current?.kitId === kitId) return editedRef.current.bundle;
    return (await openSource()).exportKitBundle(kitId);
  }, [openSource]);

  const exportKit = useCallback(async (kitId: number): Promise<ProtoDefKitMessages | null> => {
    const bundle = await exportKitBundle(kitId);
    return bundle && topLevelMessages(bundle);
  }, [exportKitBundle]);

  const exportKitWeaponSlots = useCallback(async (kitId: number): Promise<ProtoDefKitWeaponSlot[] | null> => {
    const source = editedRef.current?.kitId === kitId ? editedRef.current.source : await openSource();
    return source.exportKitWeaponSlots(kitId);
  }, [openSource]);

  const getRecipe = useCallback(async (
    kitId: number,
    weaponKey: string,
    team: Team,
    wearIndex: number,
  ): Promise<RecipeNode | null> => {
    const source = editedRef.current?.kitId === kitId ? editedRef.current.source : await openSource();
    return (await source.resolveRecipe(kitId, weaponKey, team, wearIndex))?.tree ?? null;
  }, [openSource]);

  const getRecipeWithProvenance = useCallback(async (
    kitId: number,
    weaponKey: string,
    team: Team,
    wearIndex: number,
  ): Promise<ProtoDefRecipeWithProvenance | null> => {
    const source = editedRef.current?.kitId === kitId ? editedRef.current.source : await openSource();
    return source.resolveRecipeWithProvenance(kitId, weaponKey, team, wearIndex);
  }, [openSource]);

  const clearPreviewKit = useCallback(() => {
    editOperationRef.current += 1;
    if (!editedRef.current) return;
    releaseKitPreviewSource(editedRef.current.source);
    editedRef.current = null;
    setEditGeneration((value) => value + 1);
  }, []);

  const previewKitBundle = useCallback(async (kitId: number, bundle: ProtoDefKitBundle) => {
    const operation = ++editOperationRef.current;
    const { source } = await openKitPreviewSource(
      bundle,
      loadBaseProtoDefs(getAssetUrl('protodefs-base.bin')),
      loadItemDefinitionMap(getAssetUrl('item-defs.json')),
      manifest?.paintkits.map((kit) => kit.id) ?? [],
    );
    if (operation !== editOperationRef.current) {
      releaseKitPreviewSource(source);
      return;
    }
    if (editedRef.current) releaseKitPreviewSource(editedRef.current.source);
    // The bundle is the editor's frozen snapshot, so it is kept by reference.
    editedRef.current = { kitId, source, bundle };
    setEditGeneration((value) => value + 1);
  }, [getAssetUrl, manifest]);

  useEffect(() => () => {
    editOperationRef.current += 1;
    if (editedRef.current) releaseKitPreviewSource(editedRef.current.source);
    // openSource reports its own failure to its caller.
    sourcePromiseRef.current?.then((source) => source.dispose(), () => undefined);
  }, []);

  return {
    editGeneration,
    exportKit,
    exportKitBundle,
    exportKitWeaponSlots,
    getRecipe,
    getRecipeWithProvenance,
    previewKitBundle,
    clearPreviewKit,
  };
}
