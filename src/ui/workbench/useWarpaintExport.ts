import { useState } from 'react';
import { collectMaterialOverrides, exportPathFor } from '../../export/plan';
import type { WarpaintExportInputs } from '../../workbench/exportTypes';
import { downloadBlob } from '../common/download';
import { formatSize } from '../common/formatSize';

export function useWarpaintExport(inputs: WarpaintExportInputs) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [buildNotes, setBuildNotes] = useState<string[]>([]);

  const runExport = async () => {
    setBusy(true);
    setError('');
    setDone('');
    setBuildNotes([]);
    try {
      const extras: { path: string; data: Uint8Array }[] = [];
      const notes: string[] = [];
      const unreadable = new Set<string>();
      const { definitions } = inputs;
      // Copied first: a linked texture that reloads during the export frees the URL of its old image.
      const sources = await Promise.all(inputs.items.map(async (item) => (await fetch(item.output)).blob()));

      if (definitions.packageFileCount > 0) {
        const packaged = await definitions.packageFiles();
        extras.push(...packaged.files);
        for (const path of packaged.failed) unreadable.add(path);
      }

      if (inputs.writesDefinitions) {
        const bundle = await definitions.loadKitBundle();
        if (!bundle)
          throw new Error(
            'This war paint’s definitions could not be read. Re-import them and try again.',
          );
        const [
          { buildDefinitionFiles },
          { loadSnapshotContainer, loadSnapshotLocalizations },
        ] = await Promise.all([
          import('../../export/definitions'),
          import('../../export/snapshot'),
        ]);
        const [baseContainer, localization] = await Promise.all([
          inputs.baseContainer ?? loadSnapshotContainer(),
          inputs.inGameName.trim() ? loadSnapshotLocalizations() : undefined,
        ]);
        const overrides = collectMaterialOverrides(bundle.definition);
        if (overrides.length) {
          const materials = await definitions.materialFiles(overrides);
          extras.push(...materials.files);
          for (const path of materials.failed) unreadable.add(path);
          if (materials.repaired.length) {
            notes.push(
              `${materials.repaired.length} material${materials.repaired.length === 1 ? '' : 's'} the definition names ` +
                `(${materials.repaired[0]}) only existed in the package under the other "c_" spelling, so the pack carries ` +
                'a copy under the name the definition asks for.',
            );
          }
          if (materials.missing.length) {
            notes.push(
              `${materials.missing.length} of the ${overrides.length} materials this paint names are not in the mounted package ` +
                `(for example ${materials.missing[0]}). Without them the game has nothing to draw the paint with.`,
            );
          }
        }

        const built = buildDefinitionFiles({
          baseContainer,
          bundle,
          mode: inputs.definitionsMode,
          targetDefindex: Number(inputs.targetDefindex),
          name: inputs.inGameName,
          localization: localization?.files,
        });
        extras.push(...built.files);
        notes.push(...built.warnings);
        if (localization?.failed.length) {
          notes.push(
            `The name could not be written for ${localization.failed.join(', ')} because those name files did not load. ` +
              'Export again to retry.',
          );
        }
      }

      // A replaced texture is packed whether or not the package's own copy could be read.
      for (const { ref } of inputs.items) unreadable.delete(exportPathFor(ref));
      const [firstUnreadable] = unreadable;
      if (firstUnreadable) {
        notes.push(
          `${unreadable.size} package texture${unreadable.size === 1 ? '' : 's'} could not be read ` +
            `(for example ${firstUnreadable}), so the pack leaves ${unreadable.size === 1 ? 'it' : 'them'} out.`,
        );
      }

      const { buildWarpaintExport } = await import('../../export/bundle');
      const result = await buildWarpaintExport(
        inputs.items.map((item, index) => ({
          ref: item.ref,
          source: sources[index],
          kind: item.kind,
          metadata: inputs.textureMetadata?.[item.ref],
        })),
        {
          packName: inputs.packName,
          container: inputs.container,
          compression: inputs.compression,
          paintName: inputs.paintName,
          weaponName: inputs.weaponName,
          gameBuild: inputs.gameBuild,
          snapshotDate: inputs.snapshotDate,
          requiresDefinitionBypass: inputs.writesDefinitions,
        },
        extras,
      );
      setBuildNotes(notes);
      downloadBlob(result.blob, result.fileName);
      setDone(`${result.fileName} (${formatSize(result.blob.size)})`);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The export could not be built.',
      );
    } finally {
      setBusy(false);
    }
  };

  return { busy, error, done, buildNotes, runExport };
}
