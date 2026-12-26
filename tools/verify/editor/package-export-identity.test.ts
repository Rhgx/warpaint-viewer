import assert from 'node:assert/strict';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { test } from 'vitest';
import { exportEditedPackage } from '../../../src/editor/export/packageExport';
import { normalizeProtoDefFragments } from '../../../src/protodefs/jsonFragments';
import type { ProtoDefKitBundle } from '../../../src/protodefs/types';
import type { SourcePackage } from '../../../src/source/contracts';

const encoder = new TextEncoder();

const operationText = '{"header": {"defindex": ###, "name": "template"}, "operation_node": [{}]}';
const definitionText = (name: string) => `{"header": {"defindex": &&&, "name": "${name}"}, "operation_template": {"defindex": ###}, "item": {"item_definition_template": {"defindex": 7}}}`;

function bundleOf(name: string): ProtoDefKitBundle {
  const [operation, definition] = normalizeProtoDefFragments([
    { name: 'operation.json', text: operationText },
    { name: 'definition.json', text: definitionText(name) },
  ]);
  return { definition: definition.value, operations: [operation.value], itemDefinitions: [], scopes: [] };
}

function packageOf(files: Record<string, string>): SourcePackage {
  return {
    name: 'Fixture.zip',
    format: 'zip',
    rootIsMaterials: false,
    entries: new Map(Object.entries(files).map(([path, text]) => [path, { path, size: text.length }])),
    has: (path) => path in files,
    read: async (path) => encoder.encode(files[path]),
    dispose() {},
  };
}

async function unzip(blob: Blob): Promise<Record<string, string>> {
  const reader = new ZipReader(new BlobReader(blob));
  const files: Record<string, string> = {};
  for (const entry of await reader.getEntries()) {
    if (!entry.directory) files[entry.filename] = await entry.getData(new TextWriter());
  }
  await reader.close();
  return files;
}

test('a paint that only shares ids with the package is added beside its paint, not written over it', async () => {
  const files = {
    'definitions/paint__operation.json': operationText,
    'definitions/paint__definition.json': definitionText('paint_a'),
    'misc/headerless.json': '{"operation_node": [{}]}',
  };
  const exported = await unzip((await exportEditedPackage(bundleOf('paint_b'), { package: packageOf(files), name: 'Paint' })).blob);

  const { 'definitions/paint__operation_2.json': operation, 'definitions/paint__definition_2.json': definition, ...rest } = exported;
  assert.deepEqual(rest, files);
  assert.equal(JSON.parse(operation).header.defindex, 900_000_003);
  assert.equal(JSON.parse(definition).header.defindex, 900_000_004);
  assert.equal(JSON.parse(definition).operation_template.defindex, 900_000_003);
});

test('a paint loaded from the package replaces its own files', async () => {
  const files = { 'defs/operation.json': operationText, 'defs/definition.json': definitionText('paint_a') };
  const exported = await unzip((await exportEditedPackage(bundleOf('paint_a'), { package: packageOf(files), name: 'Paint' })).blob);

  assert.deepEqual(Object.keys(exported).sort(), Object.keys(files).sort());
  assert.equal(JSON.parse(exported['defs/definition.json']).header.defindex, 900_000_002);
});
