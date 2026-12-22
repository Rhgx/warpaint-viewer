import * as THREE from 'three';
import { colorFromArray, numOr, warnOnce } from './util';

interface UnusualFunctionEntry {
  functionName: string;
  params: Record<string, unknown>;
}

export interface UnusualSystemDef {
  attributes: Record<string, unknown>;
  children: string[];
  initializers: UnusualFunctionEntry[];
  operators: UnusualFunctionEntry[];
  emitters: UnusualFunctionEntry[];
  renderers: UnusualFunctionEntry[];
  forces?: UnusualFunctionEntry[];
  constraints?: UnusualFunctionEntry[];
}

function normalizeParams(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) out[k.trim().toLowerCase().replace(/\s+/g, '_')] = v;
  return out;
}

function normName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function boolOr(v: unknown, def: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  return def;
}

function arrOr3(v: unknown, def: [number, number, number]): [number, number, number] {
  if (Array.isArray(v) && v.length >= 3 && v.every((n) => typeof n === 'number')) {
    return [v[0], v[1], v[2]];
  }
  return def;
}

// Source WORLD-space vectors (gravity, non-local bias directions) are Z-up;
// the scene is Y-up, so (x, y, z) -> (x, z, y).
function swizzleSourceWorld(v: [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(v[0], v[2], v[1]);
}


interface SphereInit {
  cp: number;
  distMin: number;
  distMax: number;
  bias: [number, number, number];
  biasAbs: [number, number, number];
  localBias: boolean;
  speedMin: number;
  speedMax: number;
  speedExp: number;
  localSpeedMin: [number, number, number] | null;
  localSpeedMax: [number, number, number] | null;
}

type RangeConfig = { min: number; max: number; exp: number };

export type ParsedInit =
  | { kind: 'sphere'; sphere: SphereInit }
  | { kind: 'velocityRandom'; sphere: SphereInit }
  | { kind: 'offset'; offset: { cp: number; min: [number, number, number]; max: [number, number, number]; local: boolean } }
  | { kind: 'positionModel'; positionModel: { cp: number; bboxScale: number; tries: number; bias: [number, number, number] } }
  | { kind: 'lifetime'; range: RangeConfig }
  | { kind: 'alpha'; range: RangeConfig }
  | { kind: 'radius'; range: RangeConfig }
  | { kind: 'colorRandom'; colors: { c1: THREE.Color; c2: THREE.Color } }
  | { kind: 'rotationRandom'; rotation: { initial: number; offMin: number; offMax: number; exp: number } }
  | { kind: 'yawFlip'; flipPercent: number }
  | { kind: 'remapScalar'; remap: { inMin: number; inMax: number; outMin: number; outMax: number; scalar: boolean } }
  | { kind: 'velocityNoise'; noise: { min: [number, number, number]; max: [number, number, number]; local: boolean; cp: number; timeScale: number; timeOffset: number; spatialScale: number; spatialOffset: [number, number, number] } }
  | { kind: 'velocityInherit'; inherit: { cp: number; scale: number } }
  | { kind: 'sequence'; sequenceRange: { min: number; max: number } };

export interface ParsedConstraint {
  kind: 'pathBetweenCps';
  path?: {
    startCp: number;
    endCp: number;
    travelTime: number;
    minDistance: number;
    maxDistance: number;
    maxDistanceMiddle: number;
    maxDistanceEnd: number;
    midPointPosition: number;
  };
}

type FadeConfig = { min: number; max: number; proportional: boolean; ease: boolean };

export type ParsedOp =
  | { kind: 'movement'; movement: { gravity: THREE.Vector3; drag: number } }
  | { kind: 'lifespanDecay' }
  // Fade times are lifetime fractions, not absolute seconds.
  | { kind: 'fadeAndKill'; fadeAndKill: { startFadeIn: number; endFadeIn: number; startFadeOut: number; endFadeOut: number; startAlphaFactor: number; endAlphaFactor: number } }
  | { kind: 'fadeIn'; fade: FadeConfig }
  | { kind: 'fadeOut'; fade: FadeConfig }
  | { kind: 'radiusScale'; radiusScale: { start: number; end: number; startTime: number; endTime: number; bias: number; ease: boolean } }
  | { kind: 'colorFade'; colorFade: { color: THREE.Color; start: number; end: number; ease: boolean } }
  | { kind: 'spin'; spin: { rate: number; stopTime: number; rateMin: number } }
  | { kind: 'lock'; lock: { cp: number; startMin: number; startMax: number; endMin: number; endMax: number; lockRot: boolean } }
  | { kind: 'lockToBone'; lockBone: { cp: number; fadeStart: number; fadeEnd: number } }
  | { kind: 'rotAxis'; rotAxis: { axis: [number, number, number]; rate: number; cp: number; local: boolean } }
  | { kind: 'oscillate'; oscillate: { field: number; rateMin: [number, number, number]; rateMax: [number, number, number]; freqMin: [number, number, number]; freqMax: [number, number, number]; multiplier: number; startPhase: number } }
  | { kind: 'maintainPath'; maintainPath: { startCp: number; endCp: number; count: number; cohesion: number } }
  | { kind: 'setChildCps'; setChildCps: { firstCp: number; count: number; firstParticle: number } }
  | { kind: 'setCpPositions'; setCpPositions: { entries: Array<{ cp: number; location: [number, number, number] }>; worldSpace: boolean; offsetFromCp: number } };

export type ParsedForce =
  | { kind: 'pull'; cp: number; amount: number; falloff: number }
  | { kind: 'twist'; cp: number; axis: [number, number, number]; amount: number; local: boolean };

export interface EmitterConfig {
  mode: 'continuous' | 'instant';
  rate: number;
  duration: number;
  startTime: number;
  count: number;
}

export function parseInitializers(list: UnusualFunctionEntry[]): ParsedInit[] {
  const out: ParsedInit[] = [];
  for (const entry of list) {
    const p = normalizeParams(entry.params);
    switch (normName(entry.functionName)) {
      case 'positionwithinsphererandom':
        out.push({
          kind: 'sphere',
          sphere: {
            cp: numOr(p.control_point_number, 0),
            distMin: numOr(p.distance_min, 0),
            distMax: numOr(p.distance_max, numOr(p.distance_min, 0)),
            bias: arrOr3(p.distance_bias, [1, 1, 1]),
            biasAbs: arrOr3(p.distance_bias_absolute_value, [0, 0, 0]),
            localBias: boolOr(p.bias_in_local_system, false),
            speedMin: numOr(p.speed_min, 0),
            speedMax: numOr(p.speed_max, numOr(p.speed_min, 0)),
            speedExp: numOr(p.speed_random_exponent, 1),
            localSpeedMin: Array.isArray(p.speed_in_local_coordinate_system_min)
              ? arrOr3(p.speed_in_local_coordinate_system_min, [0, 0, 0]) : null,
            localSpeedMax: Array.isArray(p.speed_in_local_coordinate_system_max)
              ? arrOr3(p.speed_in_local_coordinate_system_max, [0, 0, 0]) : null,
          },
        });
        break;
      case 'positionmodifyoffsetrandom':
        out.push({
          kind: 'offset',
          offset: {
            cp: numOr(p.control_point_number, 0),
            min: arrOr3(p.offset_min, [0, 0, 0]),
            max: arrOr3(p.offset_max, [0, 0, 0]),
            local: boolOr(p['offset_in_local_space_0/1'], false),
          },
        });
        break;
      case 'positiononmodelrandom':
        out.push({
          kind: 'positionModel',
          positionModel: {
            cp: numOr(p.control_point_number, 0),
            bboxScale: numOr(p.hitbox_scale, 1),
            tries: numOr(p.force_to_be_inside_model, 0),
            bias: arrOr3(p.direction_bias, [0, 0, 0]),
          },
        });
        break;
      case 'lifetimerandom':
        out.push({ kind: 'lifetime', range: { min: numOr(p.lifetime_min, 1), max: numOr(p.lifetime_max, numOr(p.lifetime_min, 1)), exp: numOr(p.lifetime_random_exponent, 1) } });
        break;
      case 'alpharandom':
        out.push({ kind: 'alpha', range: { min: numOr(p.alpha_min, 255), max: numOr(p.alpha_max, 255), exp: numOr(p.alpha_random_exponent, 1) } });
        break;
      case 'radiusrandom':
        out.push({ kind: 'radius', range: { min: numOr(p.radius_min, 1), max: numOr(p.radius_max, numOr(p.radius_min, 1)), exp: numOr(p.radius_random_exponent, 1) } });
        break;
      case 'colorrandom': {
        const c1 = colorFromArray(p.color1);
        const c2 = colorFromArray(p.color2);
        if (c1 && c2) out.push({ kind: 'colorRandom', colors: { c1, c2 } });
        break;
      }
      case 'rotationrandom':
        out.push({ kind: 'rotationRandom', rotation: { initial: numOr(p.rotation_initial, 0), offMin: numOr(p.rotation_offset_min, 0), offMax: numOr(p.rotation_offset_max, 0), exp: numOr(p.rotation_random_exponent, 1) } });
        break;
      case 'rotationyawrandom':
        // The weapon effects only set a random yaw on sprites fixed to a control point's plane
        // (orientation_type 3), which ignore it.
        break;
      case 'rotationyawfliprandom':
        out.push({ kind: 'yawFlip', flipPercent: numOr(p.flip_percentage, 0.5) });
        break;
      case 'sequencerandom':
        out.push({
          kind: 'sequence',
          sequenceRange: { min: numOr(p.sequence_min, 0), max: numOr(p.sequence_max, numOr(p.sequence_min, 0)) },
        });
        break;
      case 'remapinitialscalar': {
        const inField = numOr(p.input_field, -1);
        const outField = numOr(p.output_field, -1);
        // The only combination in these files: CREATION_TIME (8) remapped
        // onto ROTATION (4), in degrees (particles.h attribute ids).
        if (inField === 8 && outField === 4) {
          out.push({
            kind: 'remapScalar',
            remap: {
              inMin: numOr(p.input_minimum, 0),
              inMax: numOr(p.input_maximum, 1),
              outMin: numOr(p.output_minimum, 0),
              outMax: numOr(p.output_maximum, 0),
              scalar: boolOr(p.output_is_scalar_of_initial_random_range, false),
            },
          });
        } else {
          warnOnce(`remap-${inField}-${outField}`, `remap initial scalar with unhandled fields ${inField} -> ${outField}`);
        }
        break;
      }
      case 'velocitynoise':
        // C_INIT_InitialVelocityNoise samples smooth noise over creation time and spawn position, so
        // particles spawned close together leave in nearly the same direction.
        out.push({
          kind: 'velocityNoise',
          noise: {
            min: arrOr3(p.output_minimum, [0, 0, 0]),
            max: arrOr3(p.output_maximum, [0, 0, 0]),
            local: boolOr(p['apply_velocity_in_local_space_(0/1)'], false),
            cp: numOr(p.control_point_number, 0),
            timeScale: numOr(p.time_noise_coordinate_scale, 1),
            timeOffset: numOr(p.time_coordinate_offset, 0),
            spatialScale: numOr(p.spatial_noise_coordinate_scale, 0.01),
            spatialOffset: arrOr3(p.spatial_coordinate_offset, [0, 0, 0]),
          },
        });
        break;
      case 'velocityinheritfromcontrolpoint':
        out.push({ kind: 'velocityInherit', inherit: { cp: numOr(p.control_point_number, 0), scale: numOr(p.velocity_scale, 1) } });
        break;
      case 'velocityrandom':
        out.push({
          kind: 'velocityRandom',
          sphere: {
            cp: numOr(p.control_point_number, 0),
            distMin: 0, distMax: 0, bias: [1, 1, 1], biasAbs: [0, 0, 0], localBias: false,
            speedMin: numOr(p.random_speed_min, 0),
            speedMax: numOr(p.random_speed_max, numOr(p.random_speed_min, 0)),
            speedExp: 1,
            localSpeedMin: Array.isArray(p.speed_in_local_coordinate_system_min)
              ? arrOr3(p.speed_in_local_coordinate_system_min, [0, 0, 0]) : null,
            localSpeedMax: Array.isArray(p.speed_in_local_coordinate_system_max)
              ? arrOr3(p.speed_in_local_coordinate_system_max, [0, 0, 0]) : null,
          },
        });
        break;
      default:
        break;
    }
  }
  return out;
}

export function parseOperators(list: UnusualFunctionEntry[]): ParsedOp[] {
  const out: ParsedOp[] = [];
  for (const entry of list) {
    const p = normalizeParams(entry.params);
    switch (normName(entry.functionName)) {
      case 'movementbasic': {
        const g = arrOr3(p.gravity, [0, 0, 0]);
        out.push({ kind: 'movement', movement: { gravity: swizzleSourceWorld(g), drag: numOr(p.drag, 0) } });
        break;
      }
      case 'lifespandecay':
        out.push({ kind: 'lifespanDecay' });
        break;
      case 'alphafadeanddecay':
      case 'fadeandkill':
        // C_OP_FadeAndKill: doOperate compares the fade times with o = currentTime/timeToLive
        // (a lifetime fraction). The death check uses timeToLive < currentTime, independent of the
        // fade-out window, so fade-outs authored above 1 (energy orb: 2.5/3.0 on a 2.1s life)
        // never fire and the particle holds full alpha until Alpha Fade Out Random ends it.
        out.push({
          kind: 'fadeAndKill',
          fadeAndKill: {
            startFadeIn: numOr(p.start_fade_in_time, 0),
            endFadeIn: numOr(p.end_fade_in_time, 0.5),
            startFadeOut: numOr(p.start_fade_out_time, 0.5),
            endFadeOut: numOr(p.end_fade_out_time, 1),
            startAlphaFactor: numOr(p.start_alpha, 1),
            endAlphaFactor: numOr(p.end_alpha, 0),
          },
        });
        break;
      case 'alphafadeinrandom':
        out.push({
          kind: 'fadeIn',
          fade: {
            min: numOr(p.fade_in_time_min, 0),
            max: numOr(p.fade_in_time_max, numOr(p.fade_in_time_min, 0)),
            proportional: boolOr(p['proportional_0/1'], true),
            ease: false,
          },
        });
        break;
      case 'alphafadeoutrandom':
        out.push({
          kind: 'fadeOut',
          fade: {
            min: numOr(p.fade_out_time_min, 0),
            max: numOr(p.fade_out_time_max, numOr(p.fade_out_time_min, 0)),
            proportional: boolOr(p['proportional_0/1'], true),
            ease: boolOr(p.ease_in_and_out, false),
          },
        });
        break;
      case 'radiusscale':
        out.push({
          kind: 'radiusScale',
          radiusScale: {
            start: numOr(p.radius_start_scale, 1),
            end: numOr(p.radius_end_scale, 1),
            startTime: numOr(p.start_time, 0),
            endTime: numOr(p.end_time, 1),
            bias: numOr(p.scale_bias, 0.5),
            ease: boolOr(p.ease_in_and_out, false),
          },
        });
        break;
      case 'colorfade': {
        const c = colorFromArray(p.color_fade);
        if (c) {
          out.push({
            kind: 'colorFade',
            colorFade: { color: c, start: numOr(p.fade_start_time, 0), end: numOr(p.fade_end_time, 1), ease: boolOr(p.ease_in_and_out, false) },
          });
        }
        break;
      }
      case 'rotationspinroll':
        out.push({ kind: 'spin', spin: { rate: numOr(p.spin_rate_degrees, 0), stopTime: numOr(p.spin_stop_time, 0), rateMin: numOr(p.spin_rate_min, 0) } });
        break;
      case 'movementlocktocontrolpoint':
        out.push({
          kind: 'lock',
          lock: {
            cp: numOr(p.control_point_number, 0),
            startMin: numOr(p.start_fadeout_min, 1),
            startMax: numOr(p.start_fadeout_max, numOr(p.start_fadeout_min, 1)),
            endMin: numOr(p.end_fadeout_min, 1),
            endMax: numOr(p.end_fadeout_max, numOr(p.end_fadeout_min, 1)),
            lockRot: boolOr(p.lock_rotation, false),
          },
        });
        break;
      case 'movementlocktobone':
        out.push({
          kind: 'lockToBone',
          lockBone: {
            cp: numOr(p.control_point_number, 0),
            fadeStart: numOr(p.lifetime_fade_start, 0),
            fadeEnd: numOr(p.lifetime_fade_end, 0),
          },
        });
        break;
      case 'movementrotateparticlearoundaxis':
        out.push({
          kind: 'rotAxis',
          rotAxis: {
            axis: arrOr3(p.rotation_axis, [0, 0, 1]),
            rate: numOr(p.rotation_rate, 0),
            cp: numOr(p.control_point, 0),
            local: boolOr(p.use_local_space, false),
          },
        });
        break;
      case 'oscillatevector':
        out.push({
          kind: 'oscillate',
          oscillate: {
            field: numOr(p.oscillation_field, 0),
            rateMin: arrOr3(p.oscillation_rate_min, [0, 0, 0]),
            rateMax: arrOr3(p.oscillation_rate_max, [0, 0, 0]),
            freqMin: arrOr3(p.oscillation_frequency_min, [1, 1, 1]),
            freqMax: arrOr3(p.oscillation_frequency_max, [1, 1, 1]),
            multiplier: numOr(p.oscillation_multiplier, 1),
            startPhase: numOr(p.oscillation_start_phase, 0),
          },
        });
        break;
      case 'movementmaintainpositionalongpath':
        out.push({
          kind: 'maintainPath',
          maintainPath: {
            startCp: numOr(p.start_control_point_number, 0),
            endCp: numOr(p.end_control_point_number, 0),
            count: Math.max(1, Math.round(numOr(p.particles_to_map_from_start_to_end, 1))),
            cohesion: numOr(p.cohesion_strength, 1),
          },
        });
        break;
      case 'setchildcontrolpointsfromparticlepositions':
        out.push({
          kind: 'setChildCps',
          setChildCps: {
            firstCp: numOr(p.first_control_point_to_set, 0),
            count: Math.max(1, Math.round(numOr(p['#_of_control_points_to_set'], 1))),
            firstParticle: Math.max(0, Math.round(numOr(p.first_particle_to_copy, 0))),
          },
        });
        break;
      case 'setcontrolpointpositions': {
        const entries: Array<{ cp: number; location: [number, number, number] }> = [];
        for (const ord of ['first', 'second', 'third', 'fourth']) {
          const cp = p[`${ord}_control_point_number`];
          const loc = p[`${ord}_control_point_location`];
          if (typeof cp === 'number' && Array.isArray(loc)) {
            entries.push({ cp, location: arrOr3(loc, [0, 0, 0]) });
          }
        }
        out.push({
          kind: 'setCpPositions',
          setCpPositions: {
            entries,
            worldSpace: boolOr(p.set_positions_in_world_space, false),
            offsetFromCp: numOr(p.control_point_to_offset_positions_from, 0),
          },
        });
        break;
      }
      default:
        break;
    }
  }
  return out;
}

// Forces only act through Movement Basic, which sums them into its acceleration each tick.
export function parseForces(list: UnusualFunctionEntry[]): ParsedForce[] {
  const out: ParsedForce[] = [];
  for (const entry of list) {
    const p = normalizeParams(entry.params);
    switch (normName(entry.functionName)) {
      case 'pulltowardscontrolpoint':
        out.push({ kind: 'pull', cp: numOr(p.control_point_number, 0), amount: numOr(p.amount_of_force, 0), falloff: numOr(p.falloff_power, 2) });
        break;
      case 'twistaroundaxis':
        out.push({
          kind: 'twist',
          cp: numOr(p.control_point_number, 0),
          axis: arrOr3(p.twist_axis, [0, 0, 1]),
          amount: numOr(p.amount_of_force, 0),
          local: boolOr(p['object_local_space_axis_0/1'], false),
        });
        break;
      default:
        break;
    }
  }
  return out;
}

// orientation_type 3 fixes a sprite in the plane its control point faces along (-1 is the world's
// axes). Returns that control point, or null for sprites that face the camera.
export function parseFixedOrientation(renderers: UnusualFunctionEntry[]): number | null {
  for (const entry of renderers) {
    const p = normalizeParams(entry.params);
    if (numOr(p.orientation_type, 0) === 3) return numOr(p.orientation_control_point, -1);
  }
  return null;
}

// C_OP_ConstrainDistanceToPath is the motion model for the energy orb (streams from a
// start CP to an end CP over travel time), isotope's glow children and cool's barrels.
// Unrecognized constraints are ignored silently, as unrecognized operators are.
export function parseConstraints(list: UnusualFunctionEntry[]): ParsedConstraint[] {
  const out: ParsedConstraint[] = [];
  for (const entry of list) {
    const p = normalizeParams(entry.params);
    switch (normName(entry.functionName)) {
      case 'constraindistancetopathbetweentwocontrolpoints':
        out.push({
          kind: 'pathBetweenCps',
          path: {
            startCp: numOr(p.start_control_point_number, 0),
            endCp: numOr(p.end_control_point_number, 0),
            travelTime: Math.max(1e-4, numOr(p.travel_time, 1)),
            minDistance: numOr(p.minimum_distance, 0),
            maxDistance: numOr(p.maximum_distance, 100),
            maxDistanceMiddle: numOr(p.maximum_distance_middle, -1),
            maxDistanceEnd: numOr(p.maximum_distance_end, -1),
            midPointPosition: numOr(p.mid_point_position, 0.5),
          },
        });
        break;
      default:
        break;
    }
  }
  return out;
}

export function parseEmitters(list: UnusualFunctionEntry[]): EmitterConfig[] {
  const out: EmitterConfig[] = [];
  for (const entry of list) {
    const p = normalizeParams(entry.params);
    const name = normName(entry.functionName);
    if (name === 'emitcontinuously') {
      out.push({
        mode: 'continuous',
        rate: Math.max(0, numOr(p.emission_rate, 0)),
        duration: numOr(p.emission_duration, 0),
        startTime: numOr(p.emission_start_time, 0),
        count: 0,
      });
    } else if (name === 'emitinstantaneously') {
      out.push({
        mode: 'instant',
        rate: 0,
        duration: 0,
        startTime: numOr(p.emission_start_time, 0),
        count: Math.max(0, Math.round(numOr(p.num_to_emit, 0))),
      });
    }
  }
  return out;
}
