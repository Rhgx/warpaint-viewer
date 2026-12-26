import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import type { TextureMetadata } from '../../data/types';
import { texturePublicPath } from '../../protodefs/values';
import { mergeAlpha, loadImage, readTexture } from '../../workbench/textureImport';
import { revokeReleasedAssetUrls, revokeTextureUrl } from '../../workbench/assetUrls';
import type { PickedTexture, TextureLink } from '../../workbench/textureLink';
import type { WarpaintAssetOverrides, WarpaintAssetState } from '../../workbench/types';
import { referenceStem } from './workbenchLabels';
import type { WorkbenchEditor } from './workbenchTypes';
import { useLinkedTextures } from './useLinkedTextures';

export function useWorkbenchAssetEdits({
  slots,
  textureMetadata,
  editor,
  onChange,
  onResetAll,
  overrides,
  setErrors,
  setBusy,
}: {
  slots: readonly { ref: string }[];
  textureMetadata: Record<string, TextureMetadata> | undefined;
  editor: WorkbenchEditor | undefined;
  onChange: (overrides: WarpaintAssetOverrides) => void;
  onResetAll?: () => void;
  overrides: WarpaintAssetOverrides;
  setErrors: Dispatch<SetStateAction<Record<string, string>>>;
  setBusy: Dispatch<SetStateAction<Record<string, boolean>>>;
}) {
  // Async imports read and commit edits after awaits, ahead of the next render.
  const assetsRef = useRef(overrides.assets);
  const revisionRef = useRef(overrides.revision);
  // The import each slot is waiting for. An older one, or one whose slot was reset meanwhile, is dropped.
  const importsRef = useRef(new Map<string, symbol>());
  // Edits of one slot rebuild in turn, so that each starts from what the one before it committed.
  const rebuildsRef = useRef(new Map<string, Promise<unknown>>());

  useLayoutEffect(() => {
    if (assetsRef.current === overrides.assets) return;
    // The app cleared the edits, as when a package is mounted.
    assetsRef.current = overrides.assets;
    importsRef.current.clear();
    setErrors({});
  }, [overrides.assets, setErrors]);

  useEffect(() => {
    const imports = importsRef.current;
    return () => imports.clear();
  }, []);

  // Keyed by id, so that saving the same file twice is announced twice.
  const [announcement, setAnnouncement] = useState({ id: 0, text: '' });

  const commit = (next: Record<string, WarpaintAssetState>) => {
    const previous = assetsRef.current;
    assetsRef.current = next;
    revisionRef.current += 1;
    onChange({ revision: revisionRef.current, assets: next });
    revokeReleasedAssetUrls(previous, next);
  };

  const setSlotError = (ref: string, message: string) => {
    setErrors((current) => {
      const next = { ...current };
      if (message) next[ref] = message;
      else delete next[ref];
      return next;
    });
  };

  const rebuild = async (
    asset: WarpaintAssetState,
  ): Promise<WarpaintAssetState> => {
    if (!asset.color) return { ...asset, output: undefined, size: undefined };
    const output = asset.alpha
      ? await mergeAlpha(asset.color.dataUrl, asset.alpha.dataUrl)
      : asset.color.dataUrl;
    try {
      const image = await loadImage(output);
      return {
        ...asset,
        output,
        size: { width: image.naturalWidth, height: image.naturalHeight },
      };
    } catch (cause) {
      if (output !== asset.color.dataUrl) revokeTextureUrl(output);
      throw cause;
    }
  };

  const startImport = (ref: string, alphaOnly: boolean) => {
    const importKey = alphaOnly ? `${ref}|alpha` : ref;
    const importId = Symbol(importKey);
    importsRef.current.set(importKey, importId);
    const isCurrent = () => importsRef.current.get(importKey) === importId;
    return {
      isCurrent,
      /** Rebuilds and commits the slot. False when a newer import or a reset replaced this one. */
      apply: (edit: (asset: WarpaintAssetState) => WarpaintAssetState): Promise<boolean> => {
        const rebuilding = (rebuildsRef.current.get(ref) ?? Promise.resolve()).then(async () => {
          if (!isCurrent()) return false;
          const rebuilt = await rebuild(edit(assetsRef.current[ref] ?? {}));
          if (!isCurrent()) {
            if (rebuilt.output !== rebuilt.color?.dataUrl) revokeTextureUrl(rebuilt.output);
            return false;
          }
          // Spread after the wait, or another slot that finished meanwhile would be lost.
          commit({ ...assetsRef.current, [ref]: rebuilt });
          return true;
        });
        rebuildsRef.current.set(ref, rebuilding.catch(() => undefined));
        return rebuilding;
      },
      finish: () => {
        if (isCurrent()) importsRef.current.delete(importKey);
        if (importsRef.current.has(ref) || importsRef.current.has(`${ref}|alpha`)) return;
        setBusy((current) => {
          const next = { ...current };
          delete next[ref];
          return next;
        });
      },
    };
  };

  const updateFile = async (
    ref: string,
    file: File | undefined,
    alphaOnly: boolean,
    link?: TextureLink,
  ): Promise<string | null> => {
    if (!file) return '';
    const { isCurrent, apply, finish } = startImport(ref, alphaOnly);
    setSlotError(ref, '');
    setBusy((current) => ({ ...current, [ref]: true }));
    let importedSource: string | undefined;
    let committed = false;
    try {
      const read = await readTexture(file, alphaOnly);
      importedSource = read.dataUrl;
      committed = await apply((current) => alphaOnly
        ? {
            ...current,
            alpha: { dataUrl: read.dataUrl, fileName: read.fileName },
          }
        : {
            ...current,
            color: { ...read, link },
            alpha: read.hasEmbeddedAlpha ? undefined : current.alpha,
          });
      if (!committed) return null;
      setAnnouncement(({ id }) => ({ id: id + 1, text: `${read.fileName} loaded` }));
      return '';
    } catch (cause) {
      if (!isCurrent()) return null;
      const message = cause instanceof Error
        ? cause.message
        : 'The file could not be imported.';
      setSlotError(ref, message);
      return message;
    } finally {
      if (!committed) revokeTextureUrl(importedSource);
      finish();
    }
  };

  const updateTexture = (ref: string, { file, link }: PickedTexture) => updateFile(ref, file, false, link);

  useLinkedTextures({
    assetsRef,
    isImporting: (ref) => importsRef.current.has(ref),
    onChanged: updateTexture,
    onMissing: (ref, fileName) => setSlotError(ref, `${fileName} is missing or can no longer be read. Keeping the last texture.`),
  });

  // Shared artwork gets a fresh reference so only the chosen use changes.
  // An image this editor already split off is replaced in place.
  const [editImportError, setEditImportError] = useState('');
  const isSplitOffReference = (ref: string) => Boolean(assetsRef.current[ref] && !textureMetadata?.[ref]);
  // The use each split-off reference was last picked for. Replacing the same image again before the first file has loaded supersedes it.
  const splitUsesRef = useRef(new Map<string, string>());
  const freshReference = (stem: string, use: string) => {
    const taken = (candidate: string) => {
      const ref = texturePublicPath(candidate) ?? '';
      return Boolean(assetsRef.current[ref] || textureMetadata?.[ref] || slots.some((slot) => slot.ref === ref)
        || (importsRef.current.has(ref) && splitUsesRef.current.get(ref) !== use));
    };
    let candidate = stem;
    for (let n = 2; taken(candidate); n += 1) candidate = `${stem}_${n}`;
    return candidate;
  };
  const importEditTexture = async (
    reference: string,
    picked: PickedTexture,
    split: boolean,
    use: string,
    onSplit: (reference: string) => void,
  ) => {
    setEditImportError('');
    const target = split ? freshReference(referenceStem(reference), use) : referenceStem(reference);
    const ref = texturePublicPath(target);
    if (!ref) return;
    if (split) splitUsesRef.current.set(ref, use);
    const error = await updateTexture(ref, picked);
    if (error === null) return;
    if (error) setEditImportError(error);
    else if (split) onSplit(target);
  };

  const replaceStickerImage = (picked: PickedTexture) => {
    const sticker = editor?.sticker;
    const active = sticker?.targets.find((target) => target.id === sticker.activeTargetId);
    if (!sticker?.onSetTargetTexture || !active?.baseReference) return;
    const ref = texturePublicPath(referenceStem(active.baseReference)) ?? '';
    const split = (active.sharedWith ?? 0) > 0 || !isSplitOffReference(ref);
    void importEditTexture(active.baseReference, picked, split, `sticker|${active.id}`, sticker.onSetTargetTexture);
  };
  const replaceVariantImage = (index: number, picked: PickedTexture) => {
    const sticker = editor?.sticker;
    const variants = sticker?.variants ?? [];
    const variant = variants.find((row) => row.index === index);
    if (!sticker?.onSetVariantBase || !variant?.baseReference) return;
    // Always split: another sticker or variant may draw the same texture.
    void importEditTexture(variant.baseReference, picked, true, `variant|${sticker.activeTargetId}|${index}`, (reference) => sticker.onSetVariantBase?.(index, reference));
  };
  const replaceTeamTexture = (team: 'red' | 'blu', picked: PickedTexture) => {
    const colors = editor?.teamColors;
    const side = colors?.[team];
    if (!colors || !side) return;
    const other = colors[team === 'red' ? 'blu' : 'red'];
    const ref = texturePublicPath(referenceStem(side)) ?? '';
    const split = !isSplitOffReference(ref) || referenceStem(other ?? '') === referenceStem(side);
    void importEditTexture(
      split ? `${referenceStem(side)}_${team}` : side,
      picked,
      split,
      `${team}|${editor?.selectionContextId}`,
      (reference) => colors.onSetTexture(team, reference),
    );
  };

  const removeAlpha = async (ref: string) => {
    const { apply, finish } = startImport(ref, true);
    try {
      await apply(({ alpha: _alpha, ...rest }) => rest);
    } finally {
      finish();
    }
  };

  const resetSlot = (ref: string) => {
    const next = { ...assetsRef.current };
    delete next[ref];
    importsRef.current.delete(ref);
    importsRef.current.delete(`${ref}|alpha`);
    setSlotError(ref, '');
    commit(next);
  };

  const resetAll = () => {
    setErrors({});
    importsRef.current.clear();
    commit({});
    onResetAll?.();
  };

  return {
    announcement,
    editImportError,
    updateFile,
    updateTexture,
    removeAlpha,
    resetSlot,
    resetAll,
    replaceStickerImage,
    replaceVariantImage,
    replaceTeamTexture,
  };
}
