import { expect, test, vi } from 'vitest';

import { useGuardedDefinitionsState } from '../../../src/app/useGuardedDefinitionsState';
import { useCustomDefinitions } from '../../../src/hooks/useCustomDefinitions';
import { mountProbe } from '../hookProbe.mjs';

vi.mock(import('../../../src/data/loader'), async (original) => ({
  ...await original(),
  loadItemDefinitionMap: async () => ({}),
}));
vi.mock(import('../../../src/editor/draftStorage'), async (original) => ({
  ...await original(),
  writeCustomSourceFiles: async () => undefined,
}));
const open = vi.hoisted(() => vi.fn());
vi.mock('../../../src/protodefs/client', () => ({
  createProtoDefSource: () => ({ open, dispose() {} }),
}));

test('a definitions import discards edits only once its file is accepted', async () => {
  const options = { manifest: null, getAssetUrl: () => null, provider: { package: null }, packageGeneration: 0, enabled: true };
  const discardEdits = vi.fn();
  const probe = mountProbe(() => {
    const definitions = useCustomDefinitions(options);
    return useGuardedDefinitionsState({ definitionsState: definitions.state, editorDirty: true, discardEdits, selectedKit: null });
  }, { confirm: () => true });
  probe.render();
  const importFile = (size) => {
    probe.current().onImport([{ name: 'proto_defs.vpd', size, arrayBuffer: async () => new ArrayBuffer(0) }]);
  };

  importFile(65 * 1024 * 1024);
  await vi.waitFor(() => expect(probe.current().diagnostics).toHaveLength(1));
  open.mockRejectedValueOnce(new Error('not a container'));
  importFile(1);
  await vi.waitFor(() => expect(open).toHaveBeenCalled());
  await vi.waitFor(() => expect(probe.current().status).toBe('empty'));
  expect(discardEdits).not.toHaveBeenCalled();

  open.mockResolvedValueOnce({ kits: [] });
  importFile(1);
  await vi.waitFor(() => expect(probe.current().status).toBe('loaded'));
  expect(discardEdits).toHaveBeenCalledTimes(1);
  probe.unmount();
});
