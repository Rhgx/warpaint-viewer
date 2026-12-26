import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import { useDraftInput } from '../../../src/ui/common/useDraftInput';
import { GraphValueField } from '../../../src/ui/editor/OperationGraphFields';

vi.mock('../../../src/ui/common/useDraftInput', () => ({ useDraftInput: vi.fn(() => ({ readOnly: true })) }));

test('a graph number shows six decimals but saves every number at full precision', () => {
  const onChange = vi.fn();
  renderToStaticMarkup(createElement(GraphValueField, {
    label: 'Offset', kind: 'vector', field: { string: '0.12345678 0' }, variables: [], onChange,
  }));
  const [[shownU], [, commitV]] = vi.mocked(useDraftInput).mock.calls;
  expect(shownU).toBe('0.123457');
  commitV('0.87654321');
  expect(onChange.mock.calls[0][0].value).toBe('0.12345678 0.87654321');
});
