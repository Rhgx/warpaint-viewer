import { expect, test, vi } from 'vitest';

import { useExportDefinitions } from '../../../src/hooks/useWorkbenchRecipes';
import { mountProbe } from '../hookProbe.mjs';

const lookup = (weapon, team, wear) => ({ type: 'texture_lookup', texture: `textures/patterns/mine/${weapon}_${team}_${wear}.webp` });

test('a pack carries the textures of every weapon, team and wear, not only the one shown', async () => {
  const resolveRecipe = vi.fn(async (_kit, weapon, team, wear) => lookup(weapon, team, wear));
  const pkg = { read: async (path) => new TextEncoder().encode(path) };
  const probe = mountProbe(useExportDefinitions);
  probe.render({
    data: { manifest: { wearLevels: [0.2, 0.4] } },
    selectedKit: { id: 100000, perWear: true, weapons: ['c_scattergun', 'c_detonator'] },
    resolveRecipe,
    kitHasTeamTextures: true,
    exportImportedKitBundle: vi.fn(),
    sourceProvider: { package: pkg, packagePathFor: (ref) => ref.replace(/^textures/, 'materials').replace(/webp$/, 'vtf') },
    packageGeneration: 0,
    editorRecipes: [{ wearIndex: 0, recipe: lookup('c_scattergun', 'red', 0) }],
    manualTextureOverrides: {},
  });

  const { files, failed } = await probe.current().packageFiles();
  probe.unmount();

  expect(failed).toEqual([]);
  expect(files.map((file) => file.path).sort()).toEqual(
    ['c_detonator', 'c_scattergun'].flatMap((weapon) => ['blu', 'red'].flatMap((team) => [0, 1].map((wear) => `materials/patterns/mine/${weapon}_${team}_${wear}.vtf`))),
  );
});
