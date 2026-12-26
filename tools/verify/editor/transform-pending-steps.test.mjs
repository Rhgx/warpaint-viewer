import { expect, test, vi } from 'vitest';

import { SeedRangeField } from '../../../src/ui/editor/SeedRangeField';
import { TextureTransformPanel } from '../../../src/ui/editor/TextureTransformPanel';
import { findElements, mountProbe } from '../hookProbe.mjs';

test('arrow steps are saved to their own layer when another is selected within the quiet time', () => {
  const saved = [];
  let draft = null;
  // One draft is shared by every layer, as in useTransformEditor.
  const layer = (name, value) => {
    const range = { mode: 'fixed', min: value, max: value };
    const fields = { rotation: range, scale: range, offsetU: range, offsetV: range };
    return {
      targetKey: name,
      fields,
      originalValues: fields,
      onFieldChange: (key, next) => { draft = [key, next.min]; },
      onInteractionStart: () => { draft = null; },
      onInteractionEnd: () => { saved.push([name, ...draft]); },
    };
  };
  const probe = mountProbe(TextureTransformPanel, { setTimeout: vi.fn(), clearTimeout: vi.fn() });
  const step = (value) => {
    const [rotation] = findElements(probe.current(), ({ type }) => type === SeedRangeField);
    rotation.props.onStep();
    rotation.props.onChange({ mode: 'fixed', min: value, max: value });
  };

  probe.render(layer('A', 10));
  step(11);
  probe.render(layer('A', 11));
  step(12);
  probe.render(layer('B', 50));
  step(51);
  probe.unmount();
  expect(saved).toEqual([['A', 'rotation', 12], ['B', 'rotation', 51]]);
});
