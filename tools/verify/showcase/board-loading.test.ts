import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

import type { WeaponEntry, WeaponMaterial } from '../../../src/data/types';
import { ShowcaseBoard } from '../../../src/showcase/ShowcaseBoard';
import type { ShowcasePaint } from '../../../src/showcase/showcaseTypes';

const loads = vi.hoisted(() => ({
  model: (_url: string): Promise<unknown> => Promise.reject(new Error('not set')),
  texture: (_url: string): Promise<unknown> => Promise.reject(new Error('not set')),
}));

vi.mock('three', async (importOriginal) => ({
  ...await importOriginal<typeof import('three')>(),
  WebGLRenderer: class {
    domElement = { width: 800, height: 450 };
    shadowMap = {};
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {}
  },
  TextureLoader: class { loadAsync(url: string) { return loads.texture(url); } },
}));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class { loadAsync(url: string) { return loads.model(url); } },
}));
vi.mock('../../../src/viewer/env', () => ({ makeEnvCube: () => new THREE.CubeTexture(), loadEditorEnvCube: () => undefined }));
vi.mock('../../../src/showcase/boardImages', () => ({
  prepareBoardImage: async (blob: Blob) => ({ blob, aspect: 1 }),
  pruneBoardImages: async () => undefined,
  saveBoardImage: async () => undefined,
}));
vi.mock('../../../src/compositor/compositor', () => ({ Compositor: class { dispose() {} } }));

const MATERIAL: WeaponMaterial = {
  phongExponent: null, phongBoost: 1, envmapTint: [1, 1, 1], normalMap: 'normal', phong: false, phongExponentFactor: null,
};
const PAINT: ShowcasePaint = { kitId: 1, kitName: 'Paint', team: 'red', wearIndex: 0, seed: '0' };
const weapon = (key: string): WeaponEntry => ({ key, name: key, model: key, material: MATERIAL });

function model(): GLTF {
  const scene = new THREE.Group();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(12, 6, 2)));
  return { scene } as unknown as GLTF;
}

/** Enough of a page for the board to build its procedural textures. */
function stubPage(): void {
  const context: object = new Proxy({}, {
    get: (_target, name) => (name === 'createImageData' ? (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }) : () => context),
    set: () => true,
  });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { devicePixelRatio: 1, setTimeout, clearTimeout }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
}

function createBoard(): ShowcaseBoard {
  const canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 450, style: {} });
  return new ShowcaseBoard({
    canvas: canvas as unknown as HTMLCanvasElement,
    weapons: ['c_pistol', 'c_knife', 'c_wrench'].map(weapon),
    modelUrl: ({ key }) => key,
    resolveTexture: (ref) => ref,
    resolveRecipe: async () => null,
    resolveMaterial: async () => MATERIAL,
    resolveCubemap: async () => null,
  });
}

let board: ShowcaseBoard;

beforeEach(() => {
  stubPage();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  loads.model = async () => model();
  loads.texture = async () => new THREE.Texture();
  board = createBoard();
});

afterEach(() => {
  board.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const placed = () => board.getSnapshot().items.map((item) => item.weaponKey);

test('a weapon whose model failed to load can be placed once the model loads', async () => {
  loads.model = async () => { throw new Error('offline'); };
  expect(await board.addAt('c_wrench', PAINT)).toBeNull();
  loads.model = async () => model();
  expect(await board.addAt('c_wrench', PAINT)).not.toBeNull();
});

test('a weapon whose model fails to load stays on the restored board', async () => {
  await board.addAt('c_pistol', PAINT, 0, 0);
  await board.addAt('c_knife', PAINT, 40, 0);
  const saved = board.getSnapshot().items;
  loads.model = async () => { throw new Error('offline'); };
  board.dispose();
  board = createBoard();
  await board.load(saved, new Set());
  expect(board.getSnapshot().items).toEqual(saved);
  board.removeMany([saved[0].id]);
  expect(placed()).toEqual(['c_knife']);
});

test('undo during a layout load cancels the layout', async () => {
  await board.addAt('c_pistol', PAINT, 0, 0);
  await board.addAt('c_pistol', PAINT, 40, 0);
  let finishWrench: (gltf: GLTF) => void = () => undefined;
  const wrench = new Promise<GLTF>((resolve) => { finishWrench = resolve; });
  loads.model = (url) => (url === 'c_wrench' ? wrench : Promise.resolve(model()));
  const layout = board.applyLayout([[{ weaponKey: 'c_knife', paint: PAINT }, { weaponKey: 'c_wrench', paint: PAINT }]]);
  // Lets the first of the two weapons finish loading.
  await new Promise((resolve) => { setTimeout(resolve); });
  await board.undo();
  finishWrench(model());
  await layout;
  expect(placed()).toEqual(['c_pistol']);
});

test('a picture that finishes loading during an undo stays off the board', async () => {
  await board.addAt('c_pistol', PAINT, 0, 0);
  const saved = board.getSnapshot().items;
  board.dispose();
  loads.model = async () => { throw new Error('offline'); };
  board = createBoard();
  await board.load(saved, new Set());
  board.removeMany([saved[0].id]);

  let finishModel: (gltf: GLTF) => void = () => undefined;
  loads.model = () => new Promise<GLTF>((resolve) => { finishModel = resolve; });
  const undone = board.undo();
  await board.addImage(new Blob(), 'Logo');
  expect(board.getSnapshot().items).toEqual([]);
  finishModel(model());
  await undone;
  expect(placed()).toEqual(['c_pistol']);
});

test('a material map that failed to load is asked for again by the next paint or weapon', async () => {
  const requests: string[] = [];
  loads.texture = async (url) => {
    requests.push(url);
    if (requests.length <= 2) throw new Error('offline');
    return new THREE.Texture();
  };
  await board.addAt('c_pistol', PAINT, 0, 0);
  await board.whenPainted();
  const id = await board.addAt('c_pistol', PAINT, 40, 0);
  await board.whenPainted();
  expect(requests).toEqual(['normal', 'normal']);
  if (!id) throw new Error('not placed');
  for (const seed of ['1', '2']) {
    board.setPaintMany([id], { seed });
    await board.whenPainted();
  }
  expect(requests).toEqual(['normal', 'normal', 'normal']);
});
