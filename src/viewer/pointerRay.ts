import type * as THREE from 'three';
import { clientToNdc } from './lighting/lightEditorHelpers';

interface PointerRayHost {
  readonly canvas: HTMLCanvasElement;
  readonly scene: THREE.Scene;
  readonly getActiveProjectionCamera: () => THREE.Camera;
}

/** Aims the raycaster through a viewport point. False when the point is outside the canvas. */
export function aimRaycaster(raycaster: THREE.Raycaster, host: PointerRayHost, clientX: number, clientY: number): boolean {
  const rect = host.canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0
    || clientX < rect.left || clientX > rect.right
    || clientY < rect.top || clientY > rect.bottom) return false;
  // Input can arrive between renders, so refresh matrixWorld before hit-testing.
  host.scene.updateMatrixWorld(true);
  const camera = host.getActiveProjectionCamera();
  camera.updateMatrixWorld();
  raycaster.setFromCamera(clientToNdc(host.canvas, clientX, clientY), camera);
  return true;
}
