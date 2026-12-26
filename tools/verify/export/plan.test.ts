import assert from 'node:assert/strict';
import { test } from 'vitest';
import { resolvePackageTextures } from '../../../src/export/plan';

test('refs that share one package file are each exported to their own path', () => {
  const refs = ['patterns/a/base', 'patterns/b/base', 'patterns/stock'];
  assert.deepEqual(
    resolvePackageTextures(refs, (ref) => ref.endsWith('/base') ? 'materials/base.vtf' : undefined),
    [{ ref: 'patterns/a/base', path: 'materials/base.vtf' }, { ref: 'patterns/b/base', path: 'materials/base.vtf' }],
  );
});
