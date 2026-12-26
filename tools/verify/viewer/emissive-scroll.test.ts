import assert from 'node:assert/strict';
import * as THREE from 'three';
import { test } from 'vitest';

import type { WeaponMaterial } from '../../../src/data/types';
import { EmissiveOverlay, type EmissiveOverlayHost } from '../../../src/viewer/overlays/emissiveOverlay';

test('the emissive scroll never jumps on either axis', async () => {
  const host = {
    centerGroup: new THREE.Group(),
    texLoader: { loadAsync: async () => new THREE.Texture() },
    renderer: { initTexture: () => undefined },
    getPaintableMeshes: () => [],
    getMaterialSide: () => THREE.FrontSide,
    getMaterialLoadToken: () => 1,
    getFirstPerson: () => null,
    isDisposed: () => false,
    invalidate: () => undefined,
  } as unknown as EmissiveOverlayHost;
  for (const scroll of [[0.11, 0.124], [0, 1.5]] as [number, number][]) {
    const overlay = new EmissiveOverlay(host);
    await overlay.applyEmissivePass({ emissiveBlend: true, emissiveBlendBaseTexture: 'base', emissiveBlendScrollVector: scroll } as WeaponMaterial, (ref) => ref, 1);
    const uniforms = overlay.material?.uniforms;
    const offset = () => new THREE.Vector2().copy(uniforms?.uEmissiveScroll.value).multiply(uniforms?.uEmissiveTime.value);
    const dt = 1 / 60;
    for (let frame = 0, last = offset(); frame < 1200; frame++) {
      overlay.stepEmissive(dt);
      const next = offset();
      for (const axis of ['x', 'y'] as const) {
        const moved = next[axis] - last[axis] - scroll[axis === 'x' ? 0 : 1] * dt;
        // The texture repeats, so only a whole repeat is invisible.
        assert.ok(Math.abs(moved - Math.round(moved)) < 1e-6, `${axis} jumped by ${moved}`);
      }
      last = next;
    }
  }
});
