import { useState } from 'react';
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
      const { definitions } = inputs;
      // Copied first: a linked texture that reloads during the export frees the URL of its old image.
      const sources = await Promise.all(inputs.items.map(async (item) => (await fetch(item.output)).blob()));

      if (definitions && definitions.packageFileCount > 0) {
        extras.push(...(await definitions.packageFiles()));
      }

      if (inputs.writesDefinitions && definitions) {
        if (inputs.definitionsMode === 'overwrite' && !inputs.targetDefindex) {
          throw new Error(
            'Choose which war paint this should replace, or add it as a new one instead.',
          );
        }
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
          inputs.baseContainer ? Promise.resolve(inputs.baseContainer) : loadSnapshotContainer(),
          inputs.inGameName.trim()
            ? loadSnapshotLocalizations()
            : Promise.resolve(new Map<string, Uint8Array>()),
        ]);
        const { collectMaterialOverrides } = await import('../../export/plan');
        const overrides = collectMaterialOverrides(bundle.definition);
        if (overrides.length) {
          const materials = await definitions.materialFiles(overrides);
          extras.push(...materials.files);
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
          mode:
            inputs.definitionsMode === 'append' ? 'append' : 'overwrite',
          targetDefindex:
            inputs.definitionsMode === 'overwrite'
              ? Number(inputs.targetDefindex)
              : undefined,
          name: inputs.inGameName,
          localization,
        });
        extras.push(...built.files);
        notes.push(...built.warnings);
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
