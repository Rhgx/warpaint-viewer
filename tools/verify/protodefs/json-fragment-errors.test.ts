import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  classifyProtoDefFragment,
  headerDefindex,
  normalizeProtoDefFragments,
} from '../../../src/protodefs/jsonFragments';
import { AppError, ERROR_CODES } from '../../../src/errors';
import { dig } from '../fixtures';

function importBroken(text: string): AppError {
  try {
    normalizeProtoDefFragments([{ name: 'broken_DEF.json', text }]);
  } catch (cause) {
    assert.ok(cause instanceof AppError);
    return cause;
  }
  assert.fail('Expected definition import to fail.');
}

test('unterminated strings and other malformed JSON get distinct codes', () => {
  assert.equal(importBroken('{"header":{"defindex":123},"name":"unfinished}').code, ERROR_CODES.definitionJsonUnterminatedString);
  assert.equal(importBroken('{"header":{"defindex":123},,}').code, ERROR_CODES.definitionJsonSyntax);
});

test('syntax diagnostics use parser offsets across LF and CRLF lines', () => {
  for (const newline of ['\n', '\r\n']) {
    const error = importBroken(`{${newline}  "operation_node": [{}]${newline}  "header": {"defindex": 123}${newline}}`);
    assert.equal(error.code, ERROR_CODES.definitionJsonSyntax);
    assert.deepEqual(error.location, { line: 3, column: 3 });
    assert.match(error.technicalDetail ?? '', /Parser: CommaExpected/);
  }
});

test('diagnostics do not accept JSONC syntax or recover partial fragments', () => {
  for (const text of [
    '{"operation_node": [{}], /* comment */ "header": {"defindex": 123}}',
    '{"operation_node": [{}], "header": {"defindex": 123,}}',
    '{"operation_node": [{}]} {"operation_node": [{}]}',
    '{"operation_node": [{}], "value": 01}',
    '{"operation_node": [{}], "value": "bad\\xescape"}',
  ]) {
    assert.equal(importBroken(text).code, ERROR_CODES.definitionJsonSyntax);
    assert.equal(classifyProtoDefFragment(text), null);
  }
  const truncated = '{"operation_node": [{}]';
  assert.equal(importBroken(truncated).code, ERROR_CODES.definitionJsonIncomplete);
  assert.equal(classifyProtoDefFragment(truncated), null);
});

test('community placeholders and outer trailing commas retain native JSON values', () => {
  const text = '  {"operation_node": [{}], "header": {"defindex": ###}, "type": "DEF_TYPE_PAINTKIT_OPERATION", "__proto__": {"kept": true}},\n';
  const [fragment] = normalizeProtoDefFragments([{ name: 'operation.json', text }]);
  assert.equal(classifyProtoDefFragment(text), 'operation');
  assert.equal(fragment.kind, 'operation');
  assert.deepEqual(fragment.value.header, { defindex: 900_000_001 });
  assert.equal(fragment.value.type, 7);
  assert.equal(Object.hasOwn(fragment.value, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(fragment.value), Object.prototype);
});

test('a placeholder names the file beside it, and files that fit equally well are reported', () => {
  const operation = (name: string) => ({ name, text: '{"header": {"defindex": ###}, "operation_node": [{}]}' });
  const definition = (name: string) => ({
    name,
    text: '{"header": {"defindex": &&&}, "operation_template": {"defindex": ###}, "item": {"item_definition_template": {"defindex": 7}}}',
  });
  const pairs = (files: { name: string; text: string }[]) => {
    const normalized = normalizeProtoDefFragments(files);
    return normalized.filter(({ kind }) => kind === 'definition').map(({ name, value, tiedFiles }) => [
      name,
      normalized.find((entry) => entry.kind === 'operation'
        && headerDefindex(entry.value) === dig(value, 'operation_template', 'defindex'))?.name,
      tiedFiles,
    ]);
  };
  assert.deepEqual(pairs([
    operation('red-blue/operation.json'), operation('blue-red/operation.json'),
    definition('blue-red/definition.json'), definition('red-blue/definition.json'),
  ]), [
    ['blue-red/definition.json', 'blue-red/operation.json', undefined],
    ['red-blue/definition.json', 'red-blue/operation.json', undefined],
  ]);
  assert.deepEqual(pairs([operation('op1.json'), operation('op2.json'), definition('def2.json')]), [['def2.json', 'op2.json', undefined]]);
  assert.deepEqual(pairs([operation('a.json'), operation('b.json'), definition('c.json')]), [['c.json', 'a.json', ['a.json', 'b.json']]]);
});

test('packs sharing placeholder tokens keep their own ids, clear of authored ones', () => {
  const operation = (name: string, defindex: string) => ({ name, text: `{"header": {"defindex": ${defindex}}, "operation_node": [{}]}` });
  const definition = (name: string, defindex: string, reference: string) => ({
    name,
    text: `{"header": {"defindex": ${defindex}, "prefabs": [{"defindex": 41}]}, "operation_template": {"defindex": ${reference}}, "item": {"item_definition_template": {"defindex": 7}}}`,
  });
  const normalized = normalizeProtoDefFragments([
    operation('skull_dev_operation.json', '###'),
    operation('skull_operation.json', '###'),
    definition('skull_definition.json', '&&&', '###'),
    definition('skull_dev_definition.json', '&&&', '###'),
    definition('exported_definition.json', '900000002', '900000001'),
    operation('exported_operation.json', '900000001'),
  ]);
  assert.deepEqual(normalized.map(({ value }) => [value.header, value.operation_template]), [
    [{ defindex: 900_000_003 }, undefined],
    [{ defindex: 900_000_004 }, undefined],
    [{ defindex: 900_000_005, prefabs: [{ defindex: 41 }] }, { defindex: 900_000_004 }],
    [{ defindex: 900_000_006, prefabs: [{ defindex: 41 }] }, { defindex: 900_000_003 }],
    [{ defindex: 900_000_002, prefabs: [{ defindex: 41 }] }, { defindex: 900_000_001 }],
    [{ defindex: 900_000_001 }, undefined],
  ]);
});
