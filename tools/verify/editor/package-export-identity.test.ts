import assert from 'node:assert/strict';
import { test } from 'vitest';
import { exportEditedPackage } from '../../../src/editor/export/packageExport';
import { normalizeProtoDefFragments } from '../../../src/protodefs/jsonFragments';
import { renameGeneratedPaint } from '../../../src/protodefs/templatePaint';
import type { ProtoDefKitBundle } from '../../../src/protodefs/types';
import type { SourcePackage } from '../../../src/source/contracts';
import { unzip } from '../fixtures';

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

async function unzipText(blob: Blob): Promise<Record<string, string>> {
  const files = await unzip(blob);
  return Object.fromEntries([...files].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]));
}

test('a paint that only shares ids with the package is added beside its paint, not written over it', async () => {
  const files = {
    'definitions/paint__operation.json': operationText,
    'definitions/paint__definition.json': definitionText('paint_a'),
    'misc/headerless.json': '{"operation_node": [{}]}',
  };
  const exported = await unzipText((await exportEditedPackage(bundleOf('paint_b'), { package: packageOf(files), name: 'Paint' })).blob);

  const { 'definitions/paint__operation_2.json': operation, 'definitions/paint__definition_2.json': definition, ...rest } = exported;
  assert.deepEqual(rest, files);
  assert.equal(JSON.parse(operation).header.defindex, 900_000_003);
  assert.equal(JSON.parse(definition).header.defindex, 900_000_004);
  assert.equal(JSON.parse(definition).operation_template.defindex, 900_000_003);
});

test('a paint loaded from the package replaces its own files', async () => {
  const files = { 'defs/operation.json': operationText, 'defs/definition.json': definitionText('paint_a') };
  const exported = await unzipText((await exportEditedPackage(bundleOf('paint_a'), { package: packageOf(files), name: 'Paint' })).blob);

  assert.deepEqual(Object.keys(exported).sort(), Object.keys(files).sort());
  assert.equal(JSON.parse(exported['defs/definition.json']).header.defindex, 900_000_002);
});

test('a paint renamed after it was loaded from the package still replaces its own files', async () => {
  const files = {
    'new_paint_123_operation.json': '{"header": {"defindex": 5, "name": "template"}, "operation_node": [{}]}',
    'new_paint_123_definition.json': '{"header": {"defindex": 123, "name": "First"}, "operation_template": {"defindex": 5}, "item": {"item_definition_template": {"defindex": 7}}}',
  };
  const loaded = Object.entries(files).map(([name, text]) => ({ name, text }));
  const renamed = renameGeneratedPaint(renameGeneratedPaint(loaded, 123, 'Second'), 123, 'Third');
  const [operation, definition] = normalizeProtoDefFragments(renamed);
  const bundle = { definition: definition.value, operations: [operation.value], itemDefinitions: [], scopes: [] };
  const exported = await unzipText((await exportEditedPackage(bundle, { package: packageOf(files), name: 'Third' })).blob);

  assert.deepEqual(Object.keys(exported).sort(), Object.keys(files).sort());
  assert.deepEqual(JSON.parse(exported['new_paint_123_definition.json']).header, { defindex: 123, name: 'Third' });
});
