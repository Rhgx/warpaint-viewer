import * as THREE from 'three';
import { BSP_MAP_LIGHTING } from './mapLighting.generated';
import { LEGACY_PAINTKIT_ICON_LIGHTING_ID, PAINTKIT_ICON_LIGHTING_ID } from './lightingPresetIds';

type AmbientCube = readonly [
  THREE.Vector3, THREE.Vector3, THREE.Vector3,
  THREE.Vector3, THREE.Vector3, THREE.Vector3,
];

export interface LightingPreset {
  id: string;
  label: string;
  build: (camera?: THREE.PerspectiveCamera, frame?: LightingFrame) => THREE.Light[];
  // Source-axis order: +X, -X, +Y, -Y, +Z, -Z. Values are linear RGB.
  ambientCube: AmbientCube;
  ambientBasis?: (camera?: THREE.PerspectiveCamera) => THREE.Matrix3;
  /** null: no background of its own, so it sits on the theme's stage colour. */
  background: number | null;
  backplate?: string;
  environmentMap?: readonly string[];
  exposure?: number;
  spotFalloff?: number;
}

type SourceLight = readonly [number, number, number, number];
type SourceVector = readonly [number, number, number];

const cube = (color: readonly [number, number, number]): AmbientCube => (
  sourceAmbientCube([color, color, color, color, color, color])
);

function sourceColor([r, g, b]: readonly number[]): THREE.Color {
  return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
}

function sourceLightIntensity(light: SourceLight): number {
  // VRAD compiles Hammer's sRGB light color to linear, then scales it by
  // brightness / 250. This reproduces the intensity vectors in the BSP's
  // LUMP_WORLDLIGHTS_HDR (for example Sawmill 600 -> 2.4x).
  return light[3] / 250;
}

function sourceAmbientCube(sourceCube: readonly (readonly number[])[]): AmbientCube {
  return sourceCube.map((face) => new THREE.Vector3(...face as [number, number, number])) as unknown as AmbientCube;
}

export interface LightingFrame {
  center: THREE.Vector3;
  dimensions: readonly [number, number, number];
  bounds: THREE.Box3;
}

function sourceCameraBasis(angles: SourceVector) {
  const pitch = THREE.MathUtils.degToRad(angles[0]);
  const yaw = THREE.MathUtils.degToRad(angles[1]);
  const forward = new THREE.Vector3(
    Math.cos(pitch) * Math.cos(yaw),
    Math.cos(pitch) * Math.sin(yaw),
    -Math.sin(pitch),
  ).normalize();
  const right = new THREE.Vector3(Math.sin(yaw), -Math.cos(yaw), 0).normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();
  return { forward, right, up };
}

function sourceVectorToCameraWorld(
  source: THREE.Vector3,
  captureAngles: SourceVector,
  camera?: THREE.PerspectiveCamera,
): THREE.Vector3 {
  const basis = sourceCameraBasis(captureAngles);
  const cameraLocal = new THREE.Vector3(
    source.dot(basis.right),
    source.dot(basis.up),
    -source.dot(basis.forward),
  );
  return camera ? cameraLocal.applyQuaternion(camera.quaternion) : cameraLocal;
}

const INSPECTION_PANEL_ANGLES: SourceVector = [0, 0, 0];

function inspectionPanelPosition(source: SourceVector): THREE.Vector3 {
  return sourceVectorToCameraWorld(
    new THREE.Vector3(...source),
    INSPECTION_PANEL_ANGLES,
  );
}

function inspectionPanelDirection(source: SourceVector): THREE.Vector3 {
  return sourceVectorToCameraWorld(
    new THREE.Vector3(...source),
    INSPECTION_PANEL_ANGLES,
  ).normalize();
}

function sourceNormalBasis(captureAngles: SourceVector, camera?: THREE.PerspectiveCamera): THREE.Matrix3 {
  const x = sourceVectorToCameraWorld(new THREE.Vector3(1, 0, 0), captureAngles, camera);
  const y = sourceVectorToCameraWorld(new THREE.Vector3(0, 1, 0), captureAngles, camera);
  const z = sourceVectorToCameraWorld(new THREE.Vector3(0, 0, 1), captureAngles, camera);
  // Columns map Source normals into viewer world space; invert so the shader
  // can evaluate its Source-ordered ambient cube from a viewer-world normal.
  return new THREE.Matrix3().set(
    x.x, y.x, z.x,
    x.y, y.y, z.y,
    x.z, y.z, z.z,
  ).invert();
}

function directional(color: THREE.ColorRepresentation, intensity: number, direction: THREE.Vector3) {
  const light = new THREE.DirectionalLight(color, intensity);
  // THREE shines from position to target, so place it opposite the Source ray.
  light.position.copy(direction).multiplyScalar(-10_000);
  light.target.position.set(0, 0, 0);
  return light;
}

function sourceEnvironmentLight(
  environment: { light: SourceLight | null; angles: SourceVector | null; pitch: number },
  captureAngles: SourceVector,
  camera?: THREE.PerspectiveCamera,
) {
  if (!environment.light) return [];
  const yaw = environment.angles?.[1] ?? 0;
  const sourceRay = new THREE.Vector3(
    Math.cos(THREE.MathUtils.degToRad(environment.pitch)) * Math.cos(THREE.MathUtils.degToRad(yaw)),
    Math.cos(THREE.MathUtils.degToRad(environment.pitch)) * Math.sin(THREE.MathUtils.degToRad(yaw)),
    Math.sin(THREE.MathUtils.degToRad(environment.pitch)),
  ).normalize();
  return [directional(
    sourceColor(environment.light),
    sourceLightIntensity(environment.light),
    sourceVectorToCameraWorld(sourceRay, captureAngles, camera),
  )];
}

function sourceCompiledLocalLight(
  light: (typeof BSP_MAP_LIGHTING.indoors.localLights)[number],
  lightingOrigin: SourceVector,
  captureAngles: SourceVector,
  camera?: THREE.PerspectiveCamera,
): THREE.DirectionalLight {
  // Source chooses up to four visible BSP world lights and evaluates their
  // attenuation at the renderable origin. A directional proxy preserves that
  // exact compiled RGB contribution on arbitrarily scaled viewer weapons.
  const color = new THREE.Color(...light.color as [number, number, number]);
  const sourceToLight = new THREE.Vector3(...light.origin as SourceVector)
    .sub(new THREE.Vector3(...lightingOrigin));
  const directionToLight = sourceVectorToCameraWorld(sourceToLight, captureAngles, camera).normalize();
  const result = new THREE.DirectionalLight(color, 1);
  result.position.copy(directionToLight).multiplyScalar(10_000);
  result.target.position.set(0, 0, 0);
  return result;
}

function inspectionLights(): THREE.Light[] {
  // Resource/UI/econ/InspectionPanel.res from tf2_misc_dir.vpk. LightDesc_t directions are
  // surface-to-light, so keep that sign rather than directional()'s light-to-surface one.
  const key = new THREE.DirectionalLight(0xffffff, 1);
  key.position.copy(inspectionPanelDirection([0, 0, -1])).multiplyScalar(10_000);
  key.target.position.set(0, 0, 0);

  // CPotteryWheelPanel passes these resource values directly to InitSpot;
  // LightDesc_t subsequently calls cos() on the raw values (radians), so the
  // effective thresholds are cos(90) and cos(1), not 90 and 1 degrees.
  const spotOuterCone = Math.acos(Math.cos(90));
  const spotInnerCone = Math.acos(Math.cos(1));
  const spot = new THREE.SpotLight(
    0xffffff,
    1 / 4.5,
    0,
    spotOuterCone,
    1 - spotInnerCone / spotOuterCone,
    0,
  );
  spot.color.setRGB(1, 0.9, 0.9);
  // Source's maxDistance is a hard cutoff. A nonzero three distance adds a smooth fade,
  // so the inspect spot stays on the constant-attenuation path.
  spot.position.copy(inspectionPanelPosition([0, 0, 100]));
  spot.target.position.copy(spot.position).add(inspectionPanelDirection([1, 0, -0.5]));

  const point = new THREE.PointLight(0xffffff, 1 / 15, 0, 0);
  point.color.setRGB(0.7, 0.8, 1);
  point.position.copy(inspectionPanelPosition([15, -50, -200]));
  return [key, spot, point];
}

function legacyInspectionLights(): THREE.Light[] {
  const key = directional(0xffffff, 1, new THREE.Vector3(0, -1, 0));

  const spot = new THREE.SpotLight(0xffffff, 1 / 4.5, 1000, Math.PI / 2, 0.36, 0);
  spot.color.setRGB(1, 0.9, 0.9);
  spot.position.set(0, 100, 0);
  spot.target.position.set(0, 50, 100);

  const point = new THREE.PointLight(0xffffff, 1 / 15, 1000, 0);
  point.color.setRGB(0.7, 0.8, 1);
  point.position.set(50, -200, 15);
  return [key, spot, point];
}

function fogBackground(color: readonly number[] | null): number | null {
  if (!color) return null;
  return (color[0] << 16) | (color[1] << 8) | color[2];
}

function ambientProbeBackground(sourceCube: readonly (readonly number[])[]): number {
  const average = [0, 1, 2].map((channel) => (
    sourceCube.reduce((sum, face) => sum + face[channel], 0) / sourceCube.length
  ));
  // Probe values are already linear; convert to the color space THREE.Color backgrounds use.
  // This keeps the compiled warm-brown ambience rather than a hand-authored color.
  return new THREE.Color(average[0], average[1], average[2]).getHex(THREE.SRGBColorSpace);
}

const mapPreset = (id: keyof typeof BSP_MAP_LIGHTING): LightingPreset => {
  const source = BSP_MAP_LIGHTING[id];
  const isLocal = source.focusDistance > 0 && source.sampleOrigin !== null;
  const cubemapRoot = `${import.meta.env.BASE_URL}data/env/map-cubemaps/${source.map}/${source.cubemapOrigin.join('_')}`;
  return {
    id,
    label: source.label,
    background: isLocal
      ? ambientProbeBackground(source.ambientProbe.cube)
      : fogBackground(source.fog?.color ?? null),
    // Actual in-map captures are baked into blurred 2D backplates. Lighting
    // still comes exclusively from the BSP data above.
    backplate: `${import.meta.env.BASE_URL}data/env/backplates/${id}.webp`,
    // Source SDK 2013's default mat_autoexposure_max. An isolated weapon
    // against sky converges near this end of TF2's 0.5-2.0 HDR range.
    exposure: 2,
    // This is the nearest real env_cubemap to the map lighting sample point.
    environmentMap: ['px', 'nx', 'py', 'ny', 'pz', 'nz'].map((face) => `${cubemapRoot}/${face}.png`),
    ambientCube: sourceAmbientCube(source.ambientProbe.cube),
    ambientBasis: (camera) => sourceNormalBasis(source.captureAngles as SourceVector, camera),
    build: (camera) => isLocal
      ? source.localLights.map((light) => sourceCompiledLocalLight(
        light as (typeof BSP_MAP_LIGHTING.indoors.localLights)[number],
        source.lightingOrigin as SourceVector,
        source.captureAngles as SourceVector,
        camera,
      ))
      : sourceEnvironmentLight(
        source.environment as { light: SourceLight; angles: SourceVector; pitch: number },
        source.captureAngles as SourceVector,
        camera,
      ),
  };
};

export const LIGHTING_PRESETS: LightingPreset[] = [
  {
    id: 'inspect',
    label: 'Inspect',
    background: null,
    exposure: 1,
    spotFalloff: 25,
    // CPotteryWheelPanel::CreateDefaultLights uses 0.4 on every cube face.
    ambientCube: cube([0.4, 0.4, 0.4]),
    build: inspectionLights,
  },
  {
    id: 'inspect-legacy',
    label: 'Inspect (Legacy)',
    background: null,
    exposure: 1,
    ambientCube: cube([0.4, 0.4, 0.4]),
    build: legacyInspectionLights,
  },
  mapPreset('daylight'),
  mapPreset('overcast'),
  mapPreset('indoors'),
  mapPreset('night'),
];

// CPotteryWheelPanel::CreateDefaultLights shines one white light straight down in the panel, where
// ItemModelPanel.res pitches the model 10 degrees. This is that ray from the model's side: its idle
// animation has turned it from Y-up to Source's Z-up.
const ICON_PITCH = THREE.MathUtils.degToRad(10);
const ICON_LIGHT_RAY = new THREE.Vector3(0, -Math.cos(ICON_PITCH), Math.sin(ICON_PITCH));

const paintkitIconLighting: LightingPreset = {
  id: PAINTKIT_ICON_LIGHTING_ID,
  label: 'War Paint Icon',
  background: null,
  exposure: 1,
  ambientCube: cube([0.4, 0.4, 0.4]),
  build: () => [directional(0xffffff, 1, ICON_LIGHT_RAY)],
};

const legacyPaintkitIconLighting: LightingPreset = {
  id: LEGACY_PAINTKIT_ICON_LIGHTING_ID,
  label: 'War Paint Icon (Legacy)',
  background: null,
  exposure: 1,
  spotFalloff: 5,
  // CModelPanel::Paint sets all six studio ambient cube faces to 0.4.
  ambientCube: cube([0.4, 0.4, 0.4]),
  build: (_camera, frame) => {
    if (!frame) return [];
    // ItemModelPanel.res enables spotlight=1; CModelPanel places it at Source (0,0,200), aimed
    // 75% of the model's Z extent up. LightDesc_t takes cone bounds in radians, and three
    // expresses the inner cone as a fraction of the outer one through `penumbra`.
    const innerCone = 0.035;
    const outerCone = 0.873;
    const light = new THREE.SpotLight(
      0xffffff,
      1,
      0,
      outerCone,
      1 - innerCone / outerCone,
      0,
    );
    const sourceZExtent = frame.bounds.max.z - frame.bounds.min.z;
    light.position.set(0, 0, 200).sub(frame.center);
    light.target.position.set(0, 0, sourceZExtent * 0.75).sub(frame.center);
    return [light];
  },
};

export function getPreset(id: string): LightingPreset {
  if (id === LEGACY_PAINTKIT_ICON_LIGHTING_ID) return legacyPaintkitIconLighting;
  if (id === PAINTKIT_ICON_LIGHTING_ID) return paintkitIconLighting;
  return LIGHTING_PRESETS.find((preset) => preset.id === id) ?? LIGHTING_PRESETS[0];
}
