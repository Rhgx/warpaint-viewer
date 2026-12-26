import { createElement, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import { prepareStickerArtwork } from '../../../src/editor/sticker/stickerArtwork';
import { useStickerEditor } from '../../../src/editor/sticker/useStickerEditor';

vi.mock(import('../../../src/editor/sticker/stickerArtwork'), async (original) => ({
  ...await original(),
  prepareStickerArtwork: vi.fn(),
}));

const NAMES = ['one', 'two'];
const texture = { type: 'texture_lookup', texture: 'textures/patterns/a.webp' };
const editorCurrent = {
  definition: { header: { defindex: 1, variables: [] } },
  operation: {
    header: { defindex: 2 },
    operation_node: NAMES.map((name) => ({ stage: { apply_sticker: {
      sticker: { base: { string: `stickers/${name}` } },
      dest_tl: { string: '0.1 0.1' },
      dest_tr: { string: '0.3 0.1' },
      dest_bl: { string: '0.1 0.3' },
    } } })),
  },
};
const resolvedPreviewRecipe = () => ({
  type: 'combine_multiply',
  nodes: NAMES.map((name) => ({
    type: 'apply_sticker', base: `textures/stickers/${name}.webp`, black: 0.1, white: 0.9, gamma: 1,
    destTl: [0.1, 0.1], destTr: [0.3, 0.1], destBl: [0.1, 0.3], nodes: [texture],
  })),
});

/** Runs the hook in a real React root whose container has only what React itself reads. */
function mountEditor() {
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  vi.stubGlobal('Image', class {});
  const ownerDocument = { nodeType: 9, addEventListener() {}, defaultView: window };
  const container = { nodeType: 1, tagName: 'DIV', addEventListener() {}, ownerDocument };
  const root = createRoot(container);
  const compose = vi.fn(async () => ({ target: {}, texture: {} }));
  let editor;
  let options = {
    editorCurrent,
    editorTool: 'sticker',
    provenanceRecipe: { tree: { type: 'combine_multiply', nodes: NAMES.map((name) => ({
      type: 'apply_sticker', stickers: [{ base: `textures/stickers/${name}.webp` }], nodes: [texture],
    })) } },
    resolvedPreviewRecipe: resolvedPreviewRecipe(),
    state: { seed: 0, weaponKey: 'weapon' },
    data: { manifest: { weapons: [{ key: 'weapon' }] }, resolveTexture: () => null },
    engineReady: true,
    editorTabActive: true,
    packageGeneration: 0,
    viewerRef: { current: null },
    compositorRef: { current: { compose, releaseResult() {}, stickerSampling: () => ({}), toPreviewDataUrl: () => 'data:' } },
    sourceProvider: { resolvePreview: async (ref) => ref },
    activeTextureOverrides: {},
    manualTextureOverrides: {},
    packageStickerSpecularOverrides: {},
  };
  const Probe = () => {
    const value = useStickerEditor(options);
    useLayoutEffect(() => { editor = value; });
    return null;
  };
  const render = async (changes = {}) => {
    options = { ...options, ...changes };
    flushSync(() => root.render(createElement(Probe)));
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  };
  return { render, compose, current: () => editor, unmount: () => flushSync(() => root.unmount()) };
}

test('a cancelled artwork run leaves the artwork a newer run already uses', async () => {
  const dispose = vi.fn();
  const slow = [];
  vi.mocked(prepareStickerArtwork).mockImplementation((url) => (
    url.includes('one')
      ? Promise.resolve({ url: 'blob:one', dispose })
      : new Promise((resolve) => { slow.push(resolve); })
  ));
  const editor = mountEditor();
  await editor.render();
  await editor.render({ resolvedPreviewRecipe: resolvedPreviewRecipe() });
  for (const resolve of slow) resolve({ url: 'blob:two', dispose() {} });
  await editor.render();
  expect(editor.current().props.targets[0].thumbnail).toBe('blob:one');
  expect(dispose).not.toHaveBeenCalled();
  editor.unmount();
});

test('the retained base is composed once per sticker and again for a new package', async () => {
  vi.mocked(prepareStickerArtwork).mockResolvedValue({ url: 'blob:', dispose() {} });
  const editor = mountEditor();
  await editor.render();
  expect(editor.compose).toHaveBeenCalledTimes(1);
  flushSync(() => editor.current().setActiveStickerTarget(1));
  await editor.render();
  expect(editor.compose).toHaveBeenCalledTimes(2);
  await editor.render({ packageGeneration: 1 });
  expect(editor.compose).toHaveBeenCalledTimes(3);
  editor.unmount();
});

test('restoring a sticker whose centre lies outside the texture keeps its exact corners', async () => {
  const setSessionStickerQuad = vi.fn(() => true);
  const editor = mountEditor();
  await editor.render({ setSessionStickerQuad });
  const quad = { tl: [0.9, 0.3], tr: [1.3, 0.3], bl: [0.9, 0.5] };
  editor.current().props.onInteractionStart();
  editor.current().props.onQuadRestore(quad);
  editor.current().props.onInteractionEnd();
  expect(setSessionStickerQuad.mock.calls[0]?.[1]).toEqual(quad);
  editor.unmount();
});
