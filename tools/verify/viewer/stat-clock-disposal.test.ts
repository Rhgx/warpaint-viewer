import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';

import { createTf2Uniforms } from '../../../src/viewer/materialConfig';
import { ModelLoader } from '../../../src/viewer/modelLoader';
import { StatClock, releaseStatClockAssets } from '../../../src/viewer/statClock';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shared assets outlive one clock and are all released when a renderer closes', async () => {
  const shared: (THREE.BufferGeometry | THREE.Texture)[] = [];
  vi.stubGlobal('fetch', async () => new Response(readFileSync('public/data/stat-clock/stat-clock.json')));
  vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockImplementation(async (url) => {
    const texture = new THREE.Texture<HTMLImageElement>();
    // The dial itself is never drawn, only each digit's own copy of it.
    if (!url.includes('dial')) shared.push(texture);
    return texture;
  });
  vi.spyOn(ModelLoader.prototype, 'load').mockImplementation(async () => {
    const parts = ['body', 'stattrack_dial0', 'face_happy'].map((materialName) => ({ geometry: new THREE.BufferGeometry(), materialName }));
    shared.push(...parts.map((part) => part.geometry));
    return parts;
  });

  const clock = new StatClock({ programKey: 'test', lighting: createTf2Uniforms(), envMap: new THREE.CubeTexture(), invalidate: () => undefined });
  clock.attachTo(new THREE.Group(), 'c_scattergun');
  for (const team of ['red', 'blu'] as const) {
    clock.set({ team, kills: 1 });
    await clock.ready;
  }
  const released = new Set<unknown>();
  // WebGLRenderer listens on whatever it has drawn, just like this.
  for (const asset of shared) asset.addEventListener('dispose', () => released.add(asset));
  clock.dispose();
  expect(released.size).toBe(0);

  releaseStatClockAssets();
  expect(shared).toHaveLength(9);
  expect(released.size).toBe(shared.length);
});
