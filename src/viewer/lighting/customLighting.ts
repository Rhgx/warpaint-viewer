import * as THREE from 'three';
import type { LightingFrame } from './lighting';
import type { CustomLight, CustomLightingRig, FrameVector } from './customLightingModel';

export interface CustomLightRuntime {
  definition: CustomLight;
  readonly light: THREE.PointLight | THREE.SpotLight | THREE.DirectionalLight;
  readonly target: THREE.Object3D | null;
}

/** Update an existing runtime when its authored id and type are unchanged. */
export function updateCustomLightRuntime(
  runtime: CustomLightRuntime,
  light: CustomLight,
  frame: Pick<LightingFrame, 'dimensions'> | null,
): void {
  const frameScale = customLightFrameScale(frame);

  runtime.definition = light;
  runtime.light.color.set(light.color);
  runtime.light.visible = light.enabled;
  runtime.light.position.copy(light.type === 'directional'
    ? new THREE.Vector3(...light.direction).multiplyScalar(-10 * frameScale)
    : framePositionToWorld(light.position, frame));

  // Point and spot lights fall off with inverse square. Positions are authored in
  // normalized weapon units but rendered in model units, so intensity grows with the
  // square of the scale to keep the authored brightness.
  if (light.type === 'point' && runtime.light instanceof THREE.PointLight) {
    runtime.light.intensity = light.intensity * frameScale * frameScale;
    runtime.light.distance = light.range === null ? 0 : light.range * frameScale;
  } else if (light.type === 'spot' && runtime.light instanceof THREE.SpotLight) {
    runtime.light.intensity = light.intensity * frameScale * frameScale;
    runtime.light.distance = light.range === null ? 0 : light.range * frameScale;
    runtime.light.angle = THREE.MathUtils.degToRad(light.angleDegrees);
    runtime.light.penumbra = light.softness;
    runtime.light.target.position.copy(framePositionToWorld(light.target, frame));
  } else if (light.type === 'directional' && runtime.light instanceof THREE.DirectionalLight) {
    runtime.light.intensity = light.intensity;
  }
}

function customLightFrameScale(frame: Pick<LightingFrame, 'dimensions'> | null): number {
  if (!frame) return 1;
  const dimensions = frame.dimensions;
  const largest = Math.max(...dimensions.map((value) => Math.abs(value)));
  return Number.isFinite(largest) && largest > 1e-5 ? largest : 1;
}

export function framePositionToWorld(position: FrameVector, frame: Pick<LightingFrame, 'dimensions'> | null): THREE.Vector3 {
  return new THREE.Vector3(...position).multiplyScalar(customLightFrameScale(frame));
}

export function worldPositionToFrame(position: THREE.Vector3, frame: Pick<LightingFrame, 'dimensions'> | null): FrameVector {
  const scale = customLightFrameScale(frame);
  return [position.x / scale, position.y / scale, position.z / scale];
}

/** Build one runtime light from its serializable definition. */
function buildCustomLight(light: CustomLight, frame: Pick<LightingFrame, 'dimensions'> | null): CustomLightRuntime {
  const result = light.type === 'point' ? new THREE.PointLight()
    : light.type === 'spot' ? new THREE.SpotLight()
      : new THREE.DirectionalLight();
  const runtime = { definition: light, light: result, target: 'target' in result ? result.target : null };
  updateCustomLightRuntime(runtime, light, frame);
  return runtime;
}

/** Build all runtime lights, retaining the input order for editor selection. */
export function buildCustomLights(
  rig: CustomLightingRig,
  frame: Pick<LightingFrame, 'dimensions'> | null,
): CustomLightRuntime[] {
  return rig.lights.map((light) => buildCustomLight(light, frame));
}
