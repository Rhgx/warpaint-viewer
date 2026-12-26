import { expect, test, vi } from 'vitest';

import { DefinitionsPanel } from '../../../src/ui/workbench/DefinitionsPanel';
import { findElements, mountProbe } from '../hookProbe.mjs';

vi.mock('../../../src/hooks/useOperationTemplates', () => ({
  useOperationTemplatesStatus: () => ({ failed: false }),
}));

test('an import closes the New War Paint form however its files arrive', () => {
  const state = { status: 'loaded', kits: [], diagnostics: [], stockKitNames: {}, canAddWarPaint: true };
  const probe = mountProbe(DefinitionsPanel, { clearTimeout });
  const formButton = () => findElements(probe.current(), ({ props }) => props['data-slot'] === 'definitions-new')[0];
  probe.render({ state: { ...state, importCount: 1 } });
  formButton().props.onClick();
  probe.render({ state: { ...state, importCount: 1 } });
  expect(formButton().props['aria-expanded']).toBe(true);
  probe.render({ state: { ...state, importCount: 2 } });
  expect(formButton().props['aria-expanded']).toBe(false);
  probe.unmount();
});
