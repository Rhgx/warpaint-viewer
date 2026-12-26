import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { decodeLocalization, paintkitNameToken, setPaintkitName } from '../../../src/export/localization';
import { PUBLIC_DATA } from '../fixtures';

test('overwriting a name keeps dollar signs as typed and touches nothing else', () => {
  const shipped = decodeLocalization(new Uint8Array(fs.readFileSync(path.join(PUBLIC_DATA, 'protodefs-loc', 'english.txt'))));
  const lines = shipped.text.split('\r\n');
  const row = lines.findIndex((line) => line.includes(`"${paintkitNameToken(0)}"`));
  assert.ok(row >= 0, 'the shipped file names paint kit 0');

  const name = "Cash $$ Ca$'h $&";
  const renamed = setPaintkitName(shipped, 0, name).text.split('\r\n');
  assert.ok(renamed[row].endsWith(`"${name}"`), renamed[row]);
  assert.deepEqual(renamed.toSpliced(row, 1), lines.toSpliced(row, 1));
});
