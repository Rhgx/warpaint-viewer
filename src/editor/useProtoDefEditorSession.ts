import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  assignSelectGroupExclusively,
  clearSelectGroupIds,
  setGroupTextureReference,
  type SelectGroupAssignmentResult,
  type SelectGroupAssignmentTarget,
  type SelectGroupTarget,
  type GroupTextureTarget,
} from './layers/groupMutations';
import {
  addStickerStages,
  addStickerVariant,
  equalizeStickerVariantWeights,
  moveStickerStages,
  removeStickerStages,
  removeStickerVariant,
  setStickerDestQuad,
  setStickerBaseReference,
  setStickerVariantBase,
  setStickerVariantWeight,
  type StickerQuad,
  type StickerStructureTarget,
  type StickerTarget,
} from './sticker/stickerMutations';
import {
  setTextureLayerTeamColors,
  setTextureLayerTeamTexture,
  setTextureTransformFlip,
  setTextureTransformRange,
  pushTextureTransformRangeToAllWeapons,
  type TextureTransformRangeField,
  type TextureTransformRangeValue,
  type TextureTransformTarget,
} from './transform/transformMutations';
import {
  setWeaponMaterialOverride,
  setWeaponMaterialOverrides,
  type WeaponMaterialTarget,
  type WeaponMaterialUpdate,
} from './materials/materialMutations';
import { SnapshotHistory } from './history';
import {
  serializeProtoDefKitBundle,
  type ProtoDefKitBundleJsonExport,
  type SerializeProtoDefKitOptions,
} from './export/jsonExport';
import {
  activeOperationIndex,
  applyBundleEdit,
  operationMessages,
  sameBundleContent,
  selectActiveScope,
  snapshotBundle,
  type KitViewerScope,
} from './kitBundle';
import type { ProtoDefKitBundle, ProtoDefKitMessages } from '../protodefs/types';
import {
  graphToOperation,
  validateOperationGraph,
  type OperationGraph,
} from './graph';
import { isRecordValue, varDefList } from './graph/graphBoundary';
import type { OperationMsg } from '../protodefs/messages';

/** Fetches one imported kit's bundle by its catalog id. */
type ProtoDefEditorKitLoader = (kitId: number) => Promise<ProtoDefKitBundle | null>;

export interface UseProtoDefEditorSessionOptions {
  /** The selected catalog id, or null when the editor has no kit. */
  kitId: number | null;
  /** Loads the whole kit bundle for a catalog id. */
  loadKit: ProtoDefEditorKitLoader;
  /** The viewer's weapon and wear. Picks the operation `current` exposes without resetting the session. */
  scope: KitViewerScope;
}

interface GroupTextureDefaultAssignment {
  readonly active: SelectGroupAssignmentTarget;
  readonly candidates: readonly SelectGroupAssignmentTarget[];
  readonly groupIds: readonly number[];
}

type SessionStatus = 'idle' | 'loading' | 'ready' | 'error';

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}

function isOperationMessage(value: Record<string, unknown>): value is Record<string, unknown> & OperationMsg {
  return isRecordValue(value.header) && typeof value.header.defindex === 'number';
}

/**
 * Editor-only state for one imported proto_defs kit. The mutation primitives reject
 * ambiguous edits and report the reason in `error`.
 */
export function useProtoDefEditorSession({
  kitId,
  loadKit,
  scope,
}: UseProtoDefEditorSessionOptions) {
  const [status, setStatus] = useState<SessionStatus>('idle');
  const [bundle, setBundle] = useState<ProtoDefKitBundle | null>(null);
  const [originalBundle, setOriginalBundle] = useState<ProtoDefKitBundle | null>(null);
  const [revision, setRevision] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bundleRef = useRef<ProtoDefKitBundle | null>(null);
  const originalRef = useRef<ProtoDefKitBundle | null>(null);
  const historyRef = useRef(new SnapshotHistory<ProtoDefKitBundle>());
  const requestRef = useRef(0);
  const loaderRef = useRef(loadKit);
  useLayoutEffect(() => {
    loaderRef.current = loadKit;
  });
  // Edit callbacks read the viewer's scope through a ref so they keep stable identities.
  const scopeRef = useRef(scope);
  useLayoutEffect(() => {
    scopeRef.current = scope;
  });

  // Scope only picks the exposed operation; the bundle, history and dirty state are unaffected.
  const activeIndex = bundle ? activeOperationIndex(bundle, scope) : 0;
  // The active operation's working snapshot. Do not mutate it; use the session actions.
  const current = useMemo(
    () => (bundle ? operationMessages(bundle, activeIndex) : null),
    [bundle, activeIndex],
  );
  const original = useMemo(
    () => (originalBundle ? operationMessages(originalBundle, activeIndex) : null),
    [originalBundle, activeIndex],
  );
  // Load, undo and reset share the baseline object, and every edit makes a fresh snapshot, so identity is the dirty check.
  const dirty = bundle !== originalBundle;
  const activeScope = bundle ? selectActiveScope(bundle.scopes, scope) : null;

  // A different operation is a new revision, since renderers such as the operation graph key on it.
  const [shownIndex, setShownIndex] = useState(activeIndex);
  if (shownIndex !== activeIndex) {
    setShownIndex(activeIndex);
    setRevision((value) => value + 1);
  }

  const clear = useCallback((nextStatus: SessionStatus = 'idle') => {
    originalRef.current = null;
    bundleRef.current = null;
    historyRef.current.clear();
    setOriginalBundle(null);
    setBundle(null);
    setRevision((value) => value + 1);
    setCanUndo(false);
    setCanRedo(false);
    setStatus(nextStatus);
  }, []);

  const load = useCallback(async (allowDiscard: boolean): Promise<boolean> => {
    if (kitId === null) {
      clear();
      return false;
    }
    if (bundleRef.current !== originalRef.current && !allowDiscard) {
      setError('This war paint has unsaved edits, so it was not reloaded.');
      return false;
    }
    const request = ++requestRef.current;
    clear('loading');
    setError(null);
    try {
      const loaded = await loaderRef.current(kitId);
      // A selection or loader change won while awaiting the source.
      if (request !== requestRef.current) return false;
      if (!loaded) throw new Error('The selected imported definition is no longer available.');
      const baseline = snapshotBundle(loaded);
      originalRef.current = baseline;
      bundleRef.current = baseline;
      setOriginalBundle(baseline);
      setBundle(baseline);
      setRevision((value) => value + 1);
      setStatus('ready');
      setError(null);
      return true;
    } catch (cause) {
      if (request !== requestRef.current) return false;
      clear('error');
      setError(errorMessage(cause));
      return false;
    }
  }, [clear, kitId]);

  // A kit selection starts a fresh session. Source refreshes stay explicit through reload(), so a new callback identity cannot discard work.
  useEffect(() => {
    // The load resets the ref-backed bundle and history together with their state; refs cannot be reset during render.
    // oxlint-disable-next-line react/set-state-in-effect
    void load(true);
    return () => { requestRef.current += 1; };
  }, [load]);

  // The one place a new working bundle goes live; recording history stays with the caller.
  const publish = useCallback((next: ProtoDefKitBundle) => {
    bundleRef.current = next;
    setBundle(next);
    setRevision((value) => value + 1);
    setCanUndo(historyRef.current.canUndo);
    setCanRedo(historyRef.current.canRedo);
    setError(null);
  }, []);

  // Batches the writes of one transform reset into one history entry.
  const transformGestureRef = useRef<{ baseline: ProtoDefKitBundle; recorded: boolean } | null>(null);

  const commitEdit = useCallback((prior: ProtoDefKitBundle, next: ProtoDefKitBundle) => {
    const gesture = transformGestureRef.current;
    if (!gesture?.recorded) historyRef.current.record(gesture?.baseline ?? prior);
    if (gesture) gesture.recorded = true;
    publish(next);
  }, [publish]);

  const applyEdit = useCallback((edit: (prior: ProtoDefKitMessages) => ProtoDefKitMessages): boolean => {
    const prior = bundleRef.current;
    if (!prior) {
      setError('Load an imported definition before editing it.');
      return false;
    }
    try {
      const edited = applyBundleEdit(prior, activeOperationIndex(prior, scopeRef.current), edit);
      // Writing the value a field already holds is not an edit: no undo step, and the paint stays clean.
      if (sameBundleContent(prior, edited)) return false;
      commitEdit(prior, snapshotBundle(edited));
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    }
  }, [commitEdit]);

  /** Assigns several raw ids in one undo step. */
  const assignSelectGroups = useCallback((
    active: SelectGroupAssignmentTarget,
    candidates: readonly SelectGroupAssignmentTarget[],
    groupIds: readonly number[],
  ): readonly Omit<SelectGroupAssignmentResult, 'messages'>[] | null => {
    const results: Array<Omit<SelectGroupAssignmentResult, 'messages'>> = [];
    const assigned = applyEdit((prior) => {
      let next = prior;
      for (const groupId of new Set(groupIds)) {
        const result = assignSelectGroupExclusively(next, active, candidates, groupId);
        next = result.messages;
        results.push({ action: result.action, displacedLabels: result.displacedLabels });
      }
      return next;
    });
    return assigned ? results : null;
  }, [applyEdit]);

  const clearSelectGroups = useCallback((target: SelectGroupTarget, groupIds: readonly number[]): boolean => (
    applyEdit((prior) => clearSelectGroupIds(prior, target, groupIds))
  ), [applyEdit]);

  /** Changes the group-map layout and applies optional defaults in one undo step. */
  const setGroupTexture = useCallback((
    target: GroupTextureTarget,
    textureRef: string,
    defaultAssignment?: GroupTextureDefaultAssignment,
  ): boolean => applyEdit((prior) => {
    let next = setGroupTextureReference(prior, target, textureRef);
    if (defaultAssignment) {
      // A literal map is renamed in place, so assignment targets that name the old value must follow it.
      const previousLiteral = 'kind' in target ? target.groupsValue : undefined;
      const follow = (entry: SelectGroupAssignmentTarget): SelectGroupAssignmentTarget => (
        previousLiteral !== undefined && entry.target.groupsValue === previousLiteral
          ? { ...entry, target: { ...entry.target, groupsValue: textureRef.trim() } }
          : entry
      );
      const active = follow(defaultAssignment.active);
      const candidates = defaultAssignment.candidates.map(follow);
      for (const groupId of defaultAssignment.groupIds) {
        next = assignSelectGroupExclusively(next, active, candidates, groupId).messages;
      }
    }
    return next;
  }), [applyEdit]);

  // The UI commits the quad once per completed drag, keeping one undo step.
  const setStickerQuad = useCallback((target: StickerTarget, quad: StickerQuad): boolean => (
    applyEdit((prior) => setStickerDestQuad(prior, target, quad))
  ), [applyEdit]);

  const beginTransformGesture = useCallback(() => {
    const working = bundleRef.current;
    if (working) transformGestureRef.current = { baseline: working, recorded: false };
  }, []);

  const endTransformGesture = useCallback(() => {
    transformGestureRef.current = null;
  }, []);

  const setTransformRange = useCallback((
    target: TextureTransformTarget,
    field: TextureTransformRangeField,
    value: TextureTransformRangeValue,
  ): boolean => applyEdit((prior) => setTextureTransformRange(prior, target, field, value)), [applyEdit]);

  const setTransformFlip = useCallback((
    target: TextureTransformTarget,
    axis: 'u' | 'v',
    allowed: boolean,
  ): boolean => applyEdit((prior) => setTextureTransformFlip(prior, target, axis, allowed)), [applyEdit]);

  const pushTransformRangeToAll = useCallback((
    target: TextureTransformTarget,
    field: TextureTransformRangeField,
    value: TextureTransformRangeValue,
    weaponOverridePaths: readonly (readonly string[])[],
  ): boolean => applyEdit((prior) => pushTextureTransformRangeToAllWeapons(
    prior,
    target,
    field,
    value,
    weaponOverridePaths,
  )), [applyEdit]);

  const setWeaponMaterial = useCallback((target: WeaponMaterialTarget, overridePath: string | null): boolean => (
    applyEdit((prior) => setWeaponMaterialOverride(prior, target, overridePath))
  ), [applyEdit]);

  const setWeaponMaterials = useCallback((updates: readonly WeaponMaterialUpdate[]): boolean => (
    applyEdit((prior) => setWeaponMaterialOverrides(prior, updates))
  ), [applyEdit]);

  const replaceOperationGraph = useCallback((graph: OperationGraph): boolean => {
    const prior = bundleRef.current;
    if (!prior) {
      setError('Load an imported definition before editing it.');
      return false;
    }
    const validation = validateOperationGraph(graph);
    if (!validation.valid) {
      setError(validation.diagnostics.map((diagnostic) => diagnostic.message).join(' '));
      return false;
    }
    const index = activeOperationIndex(prior, scopeRef.current);
    const messages = operationMessages(prior, index);
    if (!messages || !isOperationMessage(messages.operation)) {
      setError('The selected definition has an invalid operation message.');
      return false;
    }
    try {
      const operation = graphToOperation(graph);
      const merged = {
        ...messages.operation,
        ...operation,
        header: {
          ...messages.operation.header,
          ...operation.header,
        },
      };
      const next = snapshotBundle(applyBundleEdit(prior, index, (active) => ({ ...active, operation: merged })));
      commitEdit(prior, next);
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    }
  }, [commitEdit]);

  /** Writes one paint-kit header variable. Operation stages bind to these values, so a bound parameter changes without detaching. */
  const setDefinitionVariable = useCallback((name: string, value: string): boolean => applyEdit((prior) => {
    // Edited in place in a clone, so the authored Many<T> shape and every other entry stay as they were.
    const definition = structuredClone(prior.definition);
    const declared = isRecordValue(definition.header) ? varDefList(definition.header.variables) : [];
    const variable = declared.find((entry) => entry.name === name);
    if (!variable) throw new Error(`Variable “${name}” is not declared by this paint kit.`);
    variable.value = value;
    return { ...prior, definition };
  }), [applyEdit]);

  const addSticker = useCallback((target: StickerStructureTarget, quad: StickerQuad, baseReference: string) => (
    applyEdit((prior) => addStickerStages(prior, target, quad, baseReference))
  ), [applyEdit]);

  const removeSticker = useCallback((target: StickerStructureTarget) => (
    applyEdit((prior) => removeStickerStages(prior, target))
  ), [applyEdit]);

  const moveSticker = useCallback((target: StickerStructureTarget, direction: -1 | 1) => (
    applyEdit((prior) => moveStickerStages(prior, target, direction))
  ), [applyEdit]);

  /** Points one logical sticker at new artwork without touching stickers that shared it. */
  const setStickerBase = useCallback((target: StickerStructureTarget, baseReference: string) => (
    applyEdit((prior) => setStickerBaseReference(prior, target, baseReference))
  ), [applyEdit]);

  const setVariantWeight = useCallback((target: StickerStructureTarget, index: number, weight: number) => (
    applyEdit((prior) => setStickerVariantWeight(prior, target, index, weight))
  ), [applyEdit]);

  const addVariant = useCallback((target: StickerStructureTarget, baseReference: string) => (
    applyEdit((prior) => addStickerVariant(prior, target, baseReference))
  ), [applyEdit]);

  const removeVariant = useCallback((target: StickerStructureTarget, index: number) => (
    applyEdit((prior) => removeStickerVariant(prior, target, index))
  ), [applyEdit]);

  const setVariantBase = useCallback((target: StickerStructureTarget, index: number, baseReference: string) => (
    applyEdit((prior) => setStickerVariantBase(prior, target, index, baseReference))
  ), [applyEdit]);

  const equalizeVariantWeights = useCallback((target: StickerStructureTarget) => (
    applyEdit((prior) => equalizeStickerVariantWeights(prior, target))
  ), [applyEdit]);

  /** Gives one texture layer separate RED and BLU artwork, or folds it back to one. */
  const setLayerTeamColors = useCallback((target: Pick<TextureTransformTarget, 'stagePath'>, enabled: boolean) => (
    applyEdit((prior) => setTextureLayerTeamColors(prior, target, enabled))
  ), [applyEdit]);

  const setLayerTeamTexture = useCallback((
    target: Pick<TextureTransformTarget, 'stagePath'>,
    team: 'red' | 'blu',
    textureReference: string,
  ) => (
    applyEdit((prior) => setTextureLayerTeamTexture(prior, target, team, textureReference))
  ), [applyEdit]);

  const undo = useCallback(() => {
    const working = bundleRef.current;
    if (!working) return;
    const prior = historyRef.current.undo(working);
    if (!prior) return;
    publish(prior);
  }, [publish]);

  const redo = useCallback(() => {
    const working = bundleRef.current;
    if (!working) return;
    const next = historyRef.current.redo(working);
    if (!next) return;
    publish(next);
  }, [publish]);

  const reset = useCallback(() => {
    const baseline = originalRef.current;
    const prior = bundleRef.current;
    if (!baseline || !prior || prior === baseline) return;
    commitEdit(prior, baseline);
  }, [commitEdit]);

  /** Restores a locally saved working bundle as one undoable edit. */
  const restoreDraft = useCallback((draft: ProtoDefKitBundle): boolean => {
    const baseline = originalRef.current;
    const prior = bundleRef.current;
    if (!baseline || !prior) {
      setError('Load a war paint before restoring its draft.');
      return false;
    }
    // A draft from a different source must not leave the viewer's scope on a missing operation.
    if (draft.operations.length !== baseline.operations.length
      || JSON.stringify(draft.scopes) !== JSON.stringify(baseline.scopes)) {
      setError('This draft does not match the loaded war paint.');
      return false;
    }
    try {
      commitEdit(prior, snapshotBundle(draft));
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    }
  }, [commitEdit]);

  /** Reloads the source kit, unless there are unsaved edits. */
  const reload = useCallback(() => load(false), [load]);

  const serialize = useCallback((options: SerializeProtoDefKitOptions = {}): ProtoDefKitBundleJsonExport | null => {
    const working = bundleRef.current;
    if (!working) {
      setError('Load an imported definition before exporting it.');
      return null;
    }
    try {
      const result = serializeProtoDefKitBundle(working, options);
      setError(null);
      return result;
    } catch (cause) {
      setError(errorMessage(cause));
      return null;
    }
  }, []);

  return {
    status,
    original,
    current,
    bundle,
    originalBundle,
    activeScope,
    revision,
    dirty,
    canUndo,
    canRedo,
    error,
    assignSelectGroups,
    clearSelectGroups,
    setGroupTexture,
    setStickerDestQuad: setStickerQuad,
    addSticker,
    removeSticker,
    moveSticker,
    setStickerBase,
    setStickerVariantWeight: setVariantWeight,
    addStickerVariant: addVariant,
    removeStickerVariant: removeVariant,
    setStickerVariantBase: setVariantBase,
    equalizeStickerVariantWeights: equalizeVariantWeights,
    setLayerTeamColors,
    setLayerTeamTexture,
    beginTransformGesture,
    endTransformGesture,
    setTransformRange,
    pushTransformRangeToAll,
    setTransformFlip,
    setWeaponMaterial,
    setWeaponMaterials,
    replaceOperationGraph,
    setDefinitionVariable,
    undo,
    redo,
    reset,
    restoreDraft,
    reload,
    serialize,
  };
}
