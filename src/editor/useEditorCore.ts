import { useCallback, useEffect, useRef, useState } from 'react';

import type { PaintkitEntry } from '../data/types';
import type { useCustomDefinitions } from '../hooks/useCustomDefinitions';
import type { useStockDefinitions } from '../hooks/useStockDefinitions';
import { useStableCallback } from '../hooks/useStableCallback';
import { customKitDefindex, isCustomKitId } from '../protodefs/types';
import type { ProtoDefKitBundle, ProtoDefKitWeaponSlot, ProtoDefRecipeWithProvenance } from '../protodefs/types';
import type { SourceTextureProvider } from '../source/provider';
import { downloadBlob } from '../ui/common/download';
import { shortcutTargetsEditableContent } from '../ui/common/shortcuts';
import type { ControlsState } from '../viewer/controls';
import { CUSTOM_LIGHTING_ID } from '../viewer/lighting/customLightingModel';
import type { WorkbenchTab } from '../workbench/types';
import type { EditorDownloadFormat } from './export/definitionExport';
import { provenanceRecipeKey, provenanceStatus } from './provenanceStatus';
import { useEditorDraft } from './useEditorDraft';
import { useProtoDefEditorSession } from './useProtoDefEditorSession';

const NO_WEAPON_SLOTS: ProtoDefKitWeaponSlot[] = [];

/** A burst of edits or a drag builds one preview, once it has paused this long. */
const PREVIEW_DEBOUNCE_MS = 120;

/** Runs one task at a time; a task submitted while one is in flight replaces any waiting task. */
export function createLatestOnlyQueue(): (task: () => Promise<void>) => void {
  let busy = false;
  let waiting: (() => Promise<void>) | null = null;
  const drain = (): void => {
    const task = waiting;
    if (busy || !task) return;
    waiting = null;
    busy = true;
    void task().finally(() => {
      busy = false;
      drain();
    });
  };
  return (task) => {
    waiting = task;
    drain();
  };
}

interface UseEditorCoreOptions {
  selectedKitId: number | null;
  workbenchOpen: boolean;
  workbenchTab: WorkbenchTab;
  definitions: ReturnType<typeof useCustomDefinitions>;
  stockDefinitions: ReturnType<typeof useStockDefinitions>;
  selectedKit: PaintkitEntry | null;
  sourceProvider: SourceTextureProvider;
  state: ControlsState;
}

/**
 * The editor session for the selected paint: provenance recipe, draft persistence, preview and package export.
 */
export function useEditorCore({
  selectedKitId,
  workbenchOpen,
  workbenchTab,
  definitions,
  stockDefinitions,
  selectedKit,
  sourceProvider,
  state,
}: UseEditorCoreOptions) {
  const { editGeneration: stockEditGeneration, clearPreviewKit: clearStockPreviewKit } = stockDefinitions;
  const { clearPreviewKit: clearImportedPreviewKit } = definitions;

  const [editorRequestedKitId, setEditorRequestedKitId] = useState<number | null>(null);
  // Without a requested kit the session, draft, recipe and preview work below all stay idle.
  const editorTabOpen = workbenchOpen && workbenchTab === 'editor';

  useEffect(() => {
    if (!editorTabOpen) return;
    void Promise.all([
      import('./export/packageExport'),
      import('./export/definitionExport'),
    ]).catch(() => undefined);
  }, [editorTabOpen]);

  if (editorTabOpen && selectedKitId !== null && editorRequestedKitId !== selectedKitId) {
    setEditorRequestedKitId(selectedKitId);
  }
  // The selected kit must still be in the catalog; a selected id can outlive a removed or unloaded kit.
  const editableKitId = selectedKit && selectedKitId === editorRequestedKitId ? selectedKitId : null;
  const { exportKitBundle, exportKitWeaponSlots, getRecipeWithProvenance, previewKitBundle } =
    editableKitId !== null && isCustomKitId(editableKitId) ? definitions : stockDefinitions;
  // The viewer's weapon and wear choose which operation a per-wear paint edits.
  const editorSession = useProtoDefEditorSession({
    kitId: editableKitId,
    loadKit: exportKitBundle,
    scope: { weaponKey: state.weaponKey, wear: state.wearIndex },
  });
  const {
    status: editorStatus,
    original: editorOriginal,
    current: editorCurrent,
    bundle: editorBundle,
    originalBundle: editorOriginalBundle,
    dirty: editorDirty,
    canUndo: editorCanUndo,
    canRedo: editorCanRedo,
    error: editorSessionError,
    assignSelectGroups: assignSessionGroups,
    clearSelectGroups: clearSessionGroups,
    setGroupTexture: setSessionGroupTexture,
    setStickerDestQuad: setSessionStickerQuad,
    addSticker: addSessionSticker,
    removeSticker: removeSessionSticker,
    moveSticker: moveSessionSticker,
    setStickerBase: setSessionStickerBase,
    setStickerVariantWeight: setSessionStickerVariantWeight,
    addStickerVariant: addSessionStickerVariant,
    removeStickerVariant: removeSessionStickerVariant,
    setStickerVariantBase: setSessionStickerVariantBase,
    equalizeStickerVariantWeights: equalizeSessionStickerVariantWeights,
    setLayerTeamColors: setSessionLayerTeamColors,
    setLayerTeamTexture: setSessionLayerTeamTexture,
    beginTransformGesture: beginSessionTransformGesture,
    endTransformGesture: endSessionTransformGesture,
    setTransformRange: setSessionTransformRange,
    pushTransformRangeToAll: pushSessionTransformRangeToAll,
    setTransformFlip: setSessionTransformFlip,
    setWeaponMaterial: setSessionWeaponMaterial,
    setWeaponMaterials: setSessionWeaponMaterials,
    undo: undoEditor,
    redo: redoEditor,
    reset: resetEditor,
    restoreDraft: restoreEditorDraft,
    reload: reloadEditor,
    serialize: serializeEditor,
    replaceOperationGraph,
    setDefinitionVariable,
    revision: editorRevision,
    activeScope: editorActiveScope,
  } = editorSession;
  // Weapon slots come from the decoded source, but their paths point into the session's bundle, so each loaded
  // bundle gets its own. A re-import under the same id can move them.
  const [loadedWeaponSlots, setLoadedWeaponSlots] = useState<{
    readonly source: ProtoDefKitBundle;
    readonly slots: ProtoDefKitWeaponSlot[];
  } | null>(null);
  const weaponSlots = loadedWeaponSlots !== null && loadedWeaponSlots.source === editorOriginalBundle
    ? loadedWeaponSlots.slots
    : NO_WEAPON_SLOTS;
  useEffect(() => {
    if (editableKitId === null || !editorOriginalBundle) return;
    let cancelled = false;
    void exportKitWeaponSlots(editableKitId).then((slots) => {
      if (!cancelled) setLoadedWeaponSlots({ source: editorOriginalBundle, slots: slots ?? [] });
    });
    return () => { cancelled = true; };
  }, [editableKitId, editorOriginalBundle, exportKitWeaponSlots]);
  const [editorPreviewError, setEditorPreviewError] = useState<string | null>(null);
  const [failedExport, setFailedExport] = useState<{ readonly bundle: ProtoDefKitBundle; readonly message: string } | null>(null);
  // Another paint or a later edit retires the error, which would otherwise hide newer ones.
  const editorPackageExportError = failedExport && failedExport.bundle === editorBundle ? failedExport.message : null;
  const [editorPackageExporting, setEditorPackageExporting] = useState(false);
  const [editorPreviewPending, setEditorPreviewPending] = useState(false);
  const [editorTool, setEditorTool] = useState<'paint' | 'sticker'>('paint');
  // Parts/Transform/Graph sub-view of paint mode, kept beside editorTool since it only matters in paint mode.
  const [paintSubView, setPaintSubView] = useState<'parts' | 'transform' | 'graph'>('parts');
  const currentProvenanceRecipeKey = editableKitId !== null && state.weaponKey
    ? provenanceRecipeKey({
      kitId: editableKitId,
      sourceGeneration: isCustomKitId(editableKitId) ? definitions.generation : 'stock',
      weaponKey: state.weaponKey,
      team: state.team,
      wearIndex: state.wearIndex,
    })
    : '';
  const [loadedProvenanceRecipe, setLoadedProvenanceRecipe] = useState<{
    readonly key: string;
    readonly recipe: ProtoDefRecipeWithProvenance | null;
  } | null>(null);
  const provenanceStatusNow = provenanceStatus(loadedProvenanceRecipe, currentProvenanceRecipeKey);
  const provenanceRecipe = loadedProvenanceRecipe?.key === currentProvenanceRecipeKey
    ? loadedProvenanceRecipe.recipe
    : null;
  if (!currentProvenanceRecipeKey && loadedProvenanceRecipe) setLoadedProvenanceRecipe(null);
  const editorSourceGenerationRef = useRef(definitions.generation);

  // Retry once a restored imported paint's source hydrates, but never discard a draft being edited.
  useEffect(() => {
    if (editorSourceGenerationRef.current === definitions.generation) return;
    if (editableKitId === null) {
      editorSourceGenerationRef.current = definitions.generation;
      return;
    }
    if (editorDirty) return;
    editorSourceGenerationRef.current = definitions.generation;
    void reloadEditor();
  }, [definitions.generation, editableKitId, editorDirty, reloadEditor]);

  const editorDraftKey = editableKitId === null
    ? null
    : isCustomKitId(editableKitId)
      ? `custom:${customKitDefindex(editableKitId)}:${definitions.state.fileName ?? 'definitions'}`
      : `stock:${editableKitId}`;
  const editorDraft = useEditorDraft({
    key: editorStatus === 'ready' ? editorDraftKey : null,
    kitId: editorStatus === 'ready' ? editableKitId : null,
    paintName: selectedKit?.name,
    revision: editorRevision,
    original: editorStatus === 'ready' ? editorOriginalBundle : null,
    current: editorStatus === 'ready' ? editorBundle : null,
    dirty: editorDirty,
    restore: restoreEditorDraft,
  });
  const editorDefinitionGeneration = selectedKit && !isCustomKitId(selectedKit.id)
    ? stockEditGeneration
    : definitions.editGeneration;

  useEffect(() => {
    if (editableKitId === null || !state.weaponKey) return;
    let cancelled = false;
    void getRecipeWithProvenance(editableKitId, state.weaponKey, state.team, state.wearIndex).then((resolved) => {
      if (!cancelled) setLoadedProvenanceRecipe({ key: currentProvenanceRecipeKey, recipe: resolved });
    });
    return () => { cancelled = true; };
  }, [
    definitions,
    stockEditGeneration,
    getRecipeWithProvenance,
    editableKitId,
    editorCurrent,
    currentProvenanceRecipeKey,
    state.team,
    state.weaponKey,
    state.wearIndex,
  ]);

  const [submitPreviewBuild] = useState(() => createLatestOnlyQueue());
  // Keyed on the whole bundle so weapon or wear switches do not rebuild the preview. Each change restarts the debounce.
  useEffect(() => {
    if (editorStatus !== 'ready' || !editorBundle || editableKitId === null) return;
    let current = true;
    // Pending must cover the debounce of this external preview build, so it starts with the effect that schedules it.
    // oxlint-disable-next-line react/set-state-in-effect
    setEditorPreviewPending(true);
    setEditorPreviewError(null);
    const timer = window.setTimeout(() => {
      submitPreviewBuild(async () => {
        // A newer bundle, a kit switch or unmount ends this request; the newer one builds instead.
        if (!current) return;
        try {
          await previewKitBundle(editableKitId, editorBundle);
          if (current) setEditorPreviewPending(false);
        } catch (cause) {
          console.warn('[warpaint-viewer] editor preview could not be updated:', cause);
          if (current) {
            setEditorPreviewError('The preview could not be updated.');
            setEditorPreviewPending(false);
          }
        }
      });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [
    editableKitId,
    editorBundle,
    editorStatus,
    previewKitBundle,
    submitPreviewBuild,
  ]);

  useEffect(() => {
    // Selection changes release the isolated preview source; the imported container stays the baseline.
    return () => {
      clearImportedPreviewKit();
      clearStockPreviewKit();
    };
  }, [clearImportedPreviewKit, clearStockPreviewKit, editableKitId]);

  // Runs with the state at failure time, so edits made while the export ran do not hide its error.
  const reportExportFailure = useStableCallback((kitId: number, cause: unknown) => {
    if (kitId !== editableKitId || !editorBundle) return;
    setFailedExport({
      bundle: editorBundle,
      message: cause instanceof Error ? cause.message : 'The edited package could not be exported.',
    });
  });

  const downloadEditorPackage = (format: EditorDownloadFormat) => {
    // The whole bundle, not the active operation: a per-wear paint needs every operation and item definition.
    if (!editorBundle || editorPackageExporting || editableKitId === null) return;
    setFailedExport(null);
    setEditorPackageExporting(true);
    const pending = format === 'zip'
      ? import('./export/packageExport').then(({ exportEditedPackage }) => exportEditedPackage(editorBundle, {
          package: sourceProvider.package,
          name: selectedKit?.name,
        }))
      : import('./export/definitionExport').then(({ exportEditorDefinition }) => exportEditorDefinition(
          editorBundle,
          format,
          isCustomKitId(editableKitId) ? customKitDefindex(editableKitId) : editableKitId,
          selectedKit?.name,
          !isCustomKitId(editableKitId),
        ));
    void pending.then((result) => {
      downloadBlob(result.blob, result.fileName);
    }).catch((cause: unknown) => {
      console.error('[warpaint-viewer] package export failed:', cause);
      reportExportFailure(editableKitId, cause);
    }).finally(() => setEditorPackageExporting(false));
  };

  const downloadEditorRecovery = useCallback(() => {
    const serialized = serializeEditor({ name: selectedKit?.name });
    if (!serialized) return;
    for (const fragment of serialized.fragments) {
      downloadBlob(new Blob([fragment.text], { type: 'application/json' }), fragment.name);
    }
  }, [selectedKit?.name, serializeEditor]);

  return {
    editableKitId,
    editorStatus,
    editorOriginal,
    editorCurrent,
    editorActiveScope,
    editorDirty,
    editorCanUndo,
    editorCanRedo,
    editorSessionError,
    assignSessionGroups,
    clearSessionGroups,
    setSessionGroupTexture,
    setSessionStickerQuad,
    addSessionSticker,
    removeSessionSticker,
    moveSessionSticker,
    setSessionStickerBase,
    setSessionStickerVariantWeight,
    addSessionStickerVariant,
    removeSessionStickerVariant,
    setSessionStickerVariantBase,
    equalizeSessionStickerVariantWeights,
    setSessionLayerTeamColors,
    setSessionLayerTeamTexture,
    beginSessionTransformGesture,
    endSessionTransformGesture,
    setSessionTransformRange,
    pushSessionTransformRangeToAll,
    setSessionTransformFlip,
    setSessionWeaponMaterial,
    setSessionWeaponMaterials,
    undoEditor,
    redoEditor,
    resetEditor,
    replaceOperationGraph,
    setDefinitionVariable,
    editorRevision,
    weaponSlots,
    editorTool,
    setEditorTool,
    paintSubView,
    setPaintSubView,
    provenanceRecipe,
    provenanceStatus: provenanceStatusNow,
    editorDraftKey,
    editorDraft,
    editorDefinitionGeneration,
    editorPreviewPending,
    editorPreviewError,
    editorPackageExporting,
    editorPackageExportError,
    downloadEditorPackage,
    downloadEditorRecovery,
  };
}

export type EditorCore = ReturnType<typeof useEditorCore>;

interface UseEditorHistoryShortcutsOptions {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  draftRecovery: ReturnType<typeof useEditorDraft>['recovery'];
  saveDraft: ReturnType<typeof useEditorDraft>['save'];
  cameraMode: 'inspect' | 'advanced';
  lightingPanelOpen: boolean;
  preset: ControlsState['preset'];
  editorTabActive: boolean;
}

/** Ctrl+S saves the draft and Ctrl+Z / Ctrl+Y walk the edit history while the Edit tab is open. */
export function useEditorHistoryShortcuts({
  undo,
  redo,
  canUndo,
  canRedo,
  dirty: editorDirty,
  draftRecovery: editorDraftRecovery,
  saveDraft: saveEditorDraft,
  cameraMode,
  lightingPanelOpen,
  preset,
  editorTabActive,
}: UseEditorHistoryShortcutsOptions) {
  useEffect(() => {
    if (!editorTabActive || cameraMode === 'advanced' || (lightingPanelOpen && preset === CUSTOM_LIGHTING_ID)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !(event.ctrlKey || event.metaKey)) return;
      // A modal owns its keyboard loop; do not edit behind it, even when focus lands on the dialog.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const key = event.key.toLowerCase();
      if (key === 's' && !event.altKey && !event.shiftKey && editorDirty && !editorDraftRecovery) {
        event.preventDefault();
        saveEditorDraft();
        return;
      }
      if (shortcutTargetsEditableContent(event.target)) return;
      if (key === 'z' && !event.shiftKey && canUndo) {
        event.preventDefault();
        undo();
      } else if ((key === 'y' || (key === 'z' && event.shiftKey)) && canRedo) {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cameraMode, canRedo, canUndo, editorDirty, editorDraftRecovery, editorTabActive, lightingPanelOpen, preset, redo, saveEditorDraft, undo]);
}
