import { expect, test, vi } from 'vitest';

import { parseProtoDefGroups } from '../../../src/protodefs/container';
import { DEF_TYPE } from '../../../src/protodefs/decodeContainer';
import { FileButton } from '../../../src/ui/primitives/Button';
import { Input } from '../../../src/ui/primitives/Input';
import { ExportPanel } from '../../../src/ui/workbench/ExportPanel';
import { findElements, mountProbe } from '../hookProbe.mjs';

vi.mock(import('../../../src/protodefs/container'), async (original) => ({
  ...await original(),
  parseProtoDefGroups: vi.fn(() => [{ defType: DEF_TYPE.PAINTKIT_DEFINITION, payloads: [new Uint8Array()] }]),
}));

const props = (changes) => ({
  items: [],
  paintName: 'flames',
  importCount: 1,
  definitions: { kitId: 1000005, isImported: true, builtInKits: [], unresolvedTextureRefs: [], packageFileCount: 0 },
  ...changes,
});
const packNameInput = (probe) => findElements(probe.current(), ({ type }) => type === Input)[0];

test('export settings outlive a tab switch but not an import that replaces the paint', () => {
  const first = mountProbe(ExportPanel);
  first.render(props());
  packNameInput(first).props.onValueChange('mine');
  first.unmount();

  const reopened = mountProbe(ExportPanel);
  reopened.render(props());
  expect(packNameInput(reopened).props.value).toBe('mine');
  reopened.render(props({ importCount: 2 }));
  expect(packNameInput(reopened).props.value).not.toBe('mine');
  reopened.unmount();
});

test('a base file that is read late does not reset the paint selected meanwhile', async () => {
  const probe = mountProbe(ExportPanel);
  probe.render(props());
  const [picker] = findElements(probe.current(), ({ type }) => type === FileButton);
  let finishRead;
  picker.props.onFiles([{ name: 'proto_defs.vpd', arrayBuffer: () => new Promise((resolve) => { finishRead = resolve; }) }]);

  const other = { ...props().definitions, kitId: 1000006 };
  probe.render(props({ definitions: other, paintName: 'ice' }));
  packNameInput(probe).props.onValueChange('mine');
  finishRead(new ArrayBuffer(0));
  await vi.waitFor(() => expect(parseProtoDefGroups).toHaveBeenCalled());
  await new Promise((resolve) => { setTimeout(resolve); });
  expect(packNameInput(probe).props.value).toBe('mine');
  probe.unmount();
});
