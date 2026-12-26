import assert from 'node:assert/strict';
import * as THREE from 'three';
import { test, vi } from 'vitest';

import { createTf2Uniforms } from '../../../src/viewer/materialConfig';
import { LEGACY_PAINTKIT_ICON_LIGHTING_ID } from '../../../src/viewer/lighting/lightingPresetIds';
import { Viewer } from '../../../src/viewer/Viewer';

test('lights that need the model\'s bounds appear when it loads after the preset', () => {
  const lightGroup = new THREE.Group();
  // Just the fields frameCamera reads: the preset was chosen before any model was framed.
  const viewer = Object.assign(Object.create(Viewer.prototype), {
    activeLightingPresetId: LEGACY_PAINTKIT_ICON_LIGHTING_ID,
    camera: new THREE.PerspectiveCamera(),
    controls: { setInteractionLocked: vi.fn(), setViewDirection: vi.fn(), setFraming: vi.fn(), rescaleFraming: vi.fn(), getDistance: () => ({ framed: 50 }), getInspectQuaternion: () => new THREE.Quaternion() },
    lightEditor: { setFrame: vi.fn() },
    sheenOverlay: { setFrameData: vi.fn() },
    centerGroup: new THREE.Group(),
    framedCenter: new THREE.Vector3(),
    framedBounds: new THREE.Box3(),
    perspectiveCenterNdc: new THREE.Vector2(),
    cullableGeometries: [{ geometry: new THREE.BoxGeometry(10, 20, 30) }],
    viewInset: { right: 0, bottom: 0 },
    tf2Uniforms: createTf2Uniforms(),
    lightGroup,
    applyViewInset: vi.fn(),
    rebuildUnusualEffect: vi.fn(),
  });
  Reflect.get(Viewer.prototype, 'frameCamera').call(viewer);
  const spot = lightGroup.children.find((child) => child instanceof THREE.SpotLight);
  assert.deepEqual(spot?.position.toArray(), [0, 0, 200]);
});
