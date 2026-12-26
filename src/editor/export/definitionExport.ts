import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import type { ProtoDefKitBundle } from '../../protodefs/types';
import { sanitizePackName } from '../../export/plan';
import { loadSnapshotContainer } from '../../export/snapshot';
import { spliceProtoDefBundle } from '../../export/protoWrite';
import { serializeProtoDefKitBundle } from './jsonExport';

export type EditorDownloadFormat = 'zip' | 'json' | 'vpd';

export interface DefinitionExportResult {
  blob: Blob;
  fileName: string;
}

export async function exportEditorDefinition(
  bundle: ProtoDefKitBundle,
  format: Exclude<EditorDownloadFormat, 'zip'>,
  targetDefindex: number,
  name: string | undefined,
  overwrite: boolean,
): Promise<DefinitionExportResult> {
  const stem = sanitizePackName(name ?? '');
  if (format === 'vpd') {
    const { bytes } = spliceProtoDefBundle({
      baseBytes: await loadSnapshotContainer(),
      bundle,
      mode: overwrite ? 'overwrite' : 'append',
      targetDefindex,
    });
    return {
      blob: new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
      fileName: `${stem}-edited.vpd`,
    };
  }

  const writer = new ZipWriter(new BlobWriter('application/zip'));
  for (const fragment of serializeProtoDefKitBundle(bundle, { name }).fragments) {
    await writer.add(fragment.name, new TextReader(fragment.text));
  }
  return {
    blob: await writer.close(),
    fileName: `${stem}-edited-${format}.zip`,
  };
}
