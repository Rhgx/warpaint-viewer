import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import * as THREE from 'three';
import { LightEditor } from '../../../src/viewer/lighting/lightEditor';
import { validateCustomLightingRig, type CustomLightingRig } from '../../../src/viewer/lighting/customLightingModel';

let canvas: EventTarget & { style: { cursor: string } };
let scene: THREE.Scene;
let editor: LightEditor;
let committed: CustomLightingRig | null;

// The camera shows 40 pixels per authored unit on the z = 0 plane, with the origin at (200, 200).
beforeEach(() => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', { pointerLockElement: null, activeElement: null, createElement: () => ({ getContext: () => null }) });
  vi.stubGlobal('HTMLElement', class { blur() {} });
  canvas = Object.assign(new EventTarget(), {
    style: { cursor: '', touchAction: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
  });
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
  camera.position.z = 5;
  const root = new THREE.Group();
  scene = new THREE.Scene().add(root);
  committed = null;
  editor = new LightEditor({
    canvas: canvas as unknown as HTMLCanvasElement,
    root,
    getCamera: () => camera,
    getFrame: () => ({ dimensions: [1, 1, 1] }),
    invalidate: () => {},
    onChange: (rig) => { committed = rig; },
    onSelectionChange: () => {},
  });
});

afterEach(() => {
  editor.dispose();
  vi.unstubAllGlobals();
});

function pointer(target: EventTarget, type: string, clientX: number, clientY: number) {
  target.dispatchEvent(Object.assign(new Event(type), {
    pointerId: 1, pointerType: 'mouse', isPrimary: true, button: type === 'pointermove' ? -1 : 0, clientX, clientY,
  }));
}

test('a sun aimed out and back in many moves keeps its direction', () => {
  editor.setRig(validateCustomLightingRig({ lights: [{ id: 'sun', type: 'directional', direction: [0, 1, 0] }] }));
  editor.setEditorMode(true);
  editor.setSelectedLight('sun');

  pointer(canvas, 'pointerdown', 200, 200);
  for (let step = 1; step <= 30; step++) pointer(canvas, 'pointermove', 200 + step, 200);
  for (let step = 29; step >= 0; step--) pointer(canvas, 'pointermove', 200 + step, 200);
  pointer(window, 'pointerup', 200, 200);

  const sun = committed?.lights[0];
  assert.ok(sun?.type === 'directional');
  assert.ok(new THREE.Vector3(...sun.direction).distanceTo(new THREE.Vector3(0, 1, 0)) < 1e-9);
});

test('pressing another light blurs the focused field while its own light is still selected', () => {
  editor.setRig(validateCustomLightingRig({
    lights: [{ id: 'a', type: 'point', position: [-3, 0, 0] }, { id: 'b', type: 'point', position: [3, 0, 0] }],
  }));
  editor.setEditorMode(true);
  editor.setSelectedLight('a');
  const field = new HTMLElement();
  let selectedAtBlur: string | null = null;
  field.blur = () => { selectedAtBlur = editor.getSelectedLightId(); };
  Object.assign(document, { activeElement: field });

  pointer(canvas, 'pointerdown', 320, 200);

  assert.equal(selectedAtBlur, 'a');
  assert.equal(editor.getSelectedLightId(), 'b');
});

test('deleting a light during its gizmo drag leaves the other lights selectable', () => {
  const a = { id: 'a', type: 'point', position: [-3, 0, 0] };
  const b = { id: 'b', type: 'point', position: [3, 0, 0] };
  editor.setRig(validateCustomLightingRig({ lights: [a, b] }));
  editor.setEditorMode(true);
  editor.setSelectedLight('a');
  scene.updateMatrixWorld();

  pointer(canvas, 'pointerdown', 115, 200);
  assert.equal(canvas.style.cursor, 'grabbing');
  editor.setRig(validateCustomLightingRig({ lights: [b] }));
  pointer(canvas, 'pointerup', 115, 200);
  pointer(canvas, 'pointerdown', 320, 200);

  assert.equal(editor.getSelectedLightId(), 'b');
});
