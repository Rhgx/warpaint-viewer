import assert from 'node:assert/strict';
import { test } from 'vitest';

import { stickerCoverageQuad } from '../../../src/editor/sticker/stickerGeometry';
import { stickerQuadCenter } from '../../../src/editor/sticker/viewerStickerPlacement';
import { StickerOverlay, type StickerGizmoDrag } from '../../../src/viewer/overlays/stickerOverlay';
import { close } from '../fixtures';

test('on-model edits of a skewed sticker pivot on its painted centre and keep the skew', () => {
  const quad = { tl: [0.4, 0.4], tr: [0.6, 0.5], bl: [0.4, 0.6] } as const;
  const hit = { uv: [0.5, 0.45], chartId: null };
  const overlay: StickerOverlay = Object.assign(Object.create(StickerOverlay.prototype), {
    pickWeaponUv: () => hit,
    setStickerGizmoAnchorChart: () => undefined,
  });
  const paintedCentre = (edited: typeof quad) => stickerQuadCenter(stickerCoverageQuad(edited));

  const moved = overlay.moveStickerQuadToClientPoint(quad, 0, 0);
  assert.ok(moved);
  close(stickerQuadCenter(stickerCoverageQuad(moved)), hit.uv, 'the painted centre lands on the picked point');
  close([moved.tr[0] - moved.tl[0], moved.tr[1] - moved.tl[1]], [0.2, 0.1], 'a move keeps the authored edge');

  const drag: StickerGizmoDrag = {
    handle: 'scale-right', intent: 'scale', baseQuad: quad, startClientX: 10, startClientY: 0,
    centreClientX: 0, centreClientY: 0, handleClientX: 10, handleClientY: 0, startAngleRadians: 0,
  };
  const scaled = overlay.updateStickerGizmoDrag(drag, 20, 0, false);
  const turned = overlay.updateStickerGizmoDrag({ ...drag, handle: 'rotate', intent: 'rotate' }, 0, 10, false);
  assert.ok(scaled && turned);
  close(stickerQuadCenter(stickerCoverageQuad(scaled.quad)), paintedCentre(quad), 'scaling');
  close(stickerQuadCenter(stickerCoverageQuad(turned.quad)), paintedCentre(quad), 'turning');
  close([scaled.quad.tr[0] - scaled.quad.tl[0], scaled.quad.tr[1] - scaled.quad.tl[1]], [0.4, 0.2], 'one-axis scale');
});
