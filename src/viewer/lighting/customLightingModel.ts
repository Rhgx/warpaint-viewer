// The custom rig's constants, types and startup validation, kept free of three.js so the
// initial bundle can load a persisted rig. customLighting.ts builds the runtime lights.

/** The id used by the Lighting selector for a user-authored rig. */
export const CUSTOM_LIGHTING_ID = 'custom';
export const MAX_CUSTOM_LIGHTS = 8;

/** Positions are authored in units of the model's largest framed dimension. */
export const CUSTOM_LIGHT_POSITION_LIMIT = 10;
const CUSTOM_LIGHT_INTENSITY_LIMIT = 20;
export const CUSTOM_LIGHT_RANGE_LIMIT = 20;
/** Validator bounds, shared with the lighting UI sliders so both enforce the same range. */
export const MIN_SPOT_ANGLE_DEGREES = 1;
// Leaves room for the Inspect preset's cone (about 116.6 degrees) so a reset rig survives validation.
export const MAX_SPOT_ANGLE_DEGREES = 120;
export const CUSTOM_DIRECTION_LIMIT = 1;
export const CUSTOM_AMBIENT_MAX = 1;
export const CUSTOM_EXPOSURE_MIN = 0.1;
export const CUSTOM_EXPOSURE_MAX = 4;
export const CUSTOM_SOFTNESS_MAX = 1;

export type CustomLightType = 'point' | 'spot' | 'directional';
export type FrameVector = readonly [number, number, number];

interface CustomLightBase {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  /** sRGB colour as '#rrggbb'. */
  readonly color: string;
  readonly intensity: number;
}

interface CustomPointLight extends CustomLightBase {
  readonly type: 'point';
  readonly position: FrameVector;
  /** Null means no distance cutoff. */
  readonly range: number | null;
}

interface CustomSpotLight extends CustomLightBase {
  readonly type: 'spot';
  readonly position: FrameVector;
  readonly target: FrameVector;
  readonly range: number | null;
  readonly angleDegrees: number;
  /** 0 is a hard edge and 1 is a fully soft edge. */
  readonly softness: number;
}

interface CustomDirectionalLight extends CustomLightBase {
  readonly type: 'directional';
  /** Unit light-ray vector from the source toward the illuminated point. */
  readonly direction: FrameVector;
}

export type CustomLight = CustomPointLight | CustomSpotLight | CustomDirectionalLight;

export interface CustomLightingRig {
  readonly lights: readonly CustomLight[];
  /** Ambient cube strength used by the TF2 vertex-lit shader. */
  readonly ambient: number;
  readonly exposure: number;
  /** Preserve the material-authored, view-dependent TF2 rim highlight. */
  readonly cameraRimLight: boolean;
}

const DEFAULT_AMBIENT = 0.4;
const DEFAULT_EXPOSURE = 1;
const DEFAULT_POSITION: FrameVector = [0, 0, 0];
const DEFAULT_DIRECTION: FrameVector = [0, 0, 1];

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return clamp(typeof value === 'number' && Number.isFinite(value) ? value : fallback, min, max);
}

function readVector(value: unknown, fallback: FrameVector, limit = CUSTOM_LIGHT_POSITION_LIMIT): FrameVector {
  if (!Array.isArray(value) || value.length !== 3) return fallback;
  return [
    clampNumber(value[0], -limit, limit, fallback[0]),
    clampNumber(value[1], -limit, limit, fallback[1]),
    clampNumber(value[2], -limit, limit, fallback[2]),
  ];
}

function readDirection(value: unknown): FrameVector {
  const candidate = readVector(value, DEFAULT_DIRECTION, CUSTOM_DIRECTION_LIMIT);
  const length = Math.hypot(candidate[0], candidate[1], candidate[2]);
  if (length < 1e-5) return DEFAULT_DIRECTION;
  return [candidate[0] / length, candidate[1] / length, candidate[2] / length];
}

function readColor(value: unknown): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : '#ffffff';
}

function readString(value: unknown, fallback: string, maxLength: number): string {
  if (typeof value !== 'string') return fallback;
  const result = value.trim().slice(0, maxLength);
  return result || fallback;
}

function readRange(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return clamp(value, 0, CUSTOM_LIGHT_RANGE_LIMIT);
}

function readBase(value: Record<string, unknown>, index: number): CustomLightBase {
  return {
    id: readString(value.id, `light-${index + 1}`, 64),
    name: readString(value.name, `Light ${index + 1}`, 64),
    enabled: value.enabled !== false,
    color: readColor(value.color),
    intensity: clampNumber(value.intensity, 0, CUSTOM_LIGHT_INTENSITY_LIMIT, 1),
  };
}

function readLight(value: unknown, index: number): CustomLight {
  const object = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const base = readBase(object, index);
  switch (object.type) {
    case 'spot':
      return {
        ...base,
        type: 'spot',
        position: readVector(object.position, DEFAULT_POSITION),
        target: readVector(object.target, DEFAULT_POSITION),
        range: readRange(object.range),
        // Three's spot attenuation is a smoothstep on cos(angle), so cones wider
        // than 90 degrees are valid; MAX_SPOT_ANGLE_DEGREES sets the upper bound.
        angleDegrees: clampNumber(object.angleDegrees, MIN_SPOT_ANGLE_DEGREES, MAX_SPOT_ANGLE_DEGREES, 45),
        softness: clampNumber(object.softness, 0, CUSTOM_SOFTNESS_MAX, 0.35),
      };
    case 'directional':
      return {
        ...base,
        type: 'directional',
        direction: readDirection(object.direction),
      };
    case 'point':
    default:
      return {
        ...base,
        type: 'point',
        position: readVector(object.position, DEFAULT_POSITION),
        range: readRange(object.range),
      };
  }
}

function uniqueLights(lights: readonly CustomLight[]): CustomLight[] {
  const ids = new Set<string>();
  return lights.map((light) => {
    let id = light.id;
    let suffix = 2;
    while (ids.has(id)) id = `${light.id}-${suffix++}`;
    ids.add(id);
    return id === light.id ? light : { ...light, id };
  });
}

/**
 * Sanitizes an unknown value at the persistence and import boundary, keeping as much
 * of a partly valid rig as possible so malformed state never reaches three.js.
 */
export function validateCustomLightingRig(value: unknown): CustomLightingRig {
  const object = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const sourceLights = Array.isArray(object.lights) ? object.lights.slice(0, MAX_CUSTOM_LIGHTS) : [];
  const lights = uniqueLights(sourceLights.map((light, index) => readLight(light, index)));
  return {
    lights,
    ambient: clampNumber(object.ambient, 0, CUSTOM_AMBIENT_MAX, DEFAULT_AMBIENT),
    exposure: clampNumber(object.exposure, CUSTOM_EXPOSURE_MIN, CUSTOM_EXPOSURE_MAX, DEFAULT_EXPOSURE),
    cameraRimLight: object.cameraRimLight === true,
  };
}

export function createDefaultCustomLightingRig(): CustomLightingRig {
  return {
    ambient: DEFAULT_AMBIENT,
    exposure: DEFAULT_EXPOSURE,
    cameraRimLight: true,
    lights: [
      {
        id: 'key', name: 'Key Light', type: 'directional', enabled: true, color: '#ffffff', intensity: 1,
        direction: [0, 1, 0],
      },
      {
        id: 'spot', name: 'Spot Light', type: 'spot', enabled: true, color: '#fff3f3', intensity: 1 / 4.5,
        position: [0, 1, 0], target: [0, 0, -2], range: null,
        // Same value as THREE.MathUtils.radToDeg, which is radians * 180 / PI.
        angleDegrees: Math.acos(Math.cos(90)) * (180 / Math.PI),
        softness: 1 - Math.acos(Math.cos(1)) / Math.acos(Math.cos(90)),
      },
      {
        id: 'point', name: 'Point Light', type: 'point', enabled: true, color: '#dae7ff', intensity: 1 / 15,
        position: [0.5, -2, -0.15], range: null,
      },
    ],
  };
}
