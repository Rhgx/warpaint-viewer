import assert from 'node:assert/strict';
import * as THREE from 'three';
import { test, vi } from 'vitest';

import { ControlPoint } from '../../../src/viewer/particles/controlPoint';
import type { UnusualSystemDef } from '../../../src/viewer/particles/parse';
import { SystemInstance } from '../../../src/viewer/particles/sim';

// The fallback sprite is drawn on a canvas and textures load over HTTP; neither exists here.
vi.mock('../../../src/viewer/particles/util', async (importOriginal) => {
  const util = await importOriginal<typeof import('../../../src/viewer/particles/util')>();
  const texture = new THREE.Texture();
  return {
    ...util,
    dotTexture: () => texture,
    resolveParticleTexture: () => Promise.resolve({ texture, frames: 1, additive: true, sheet: null }),
  };
});

// Expected values are worked by hand from each Source function's documented formula. Scene space
// is Source (x, y, z) shown as (x, z, y).

type Functions = Array<[name: string, params?: Record<string, unknown>]>;

const entries = (list: Functions = []) => list.map(([functionName, params = {}]) => ({ functionName, params }));

function system(lists: { inits?: Functions; ops?: Functions; forces?: Functions; renderer?: Record<string, unknown>; rate?: number }): UnusualSystemDef {
  return {
    attributes: { max_particles: 4 },
    children: [],
    initializers: entries(lists.inits),
    operators: entries(lists.ops),
    forces: entries(lists.forces),
    constraints: [],
    emitters: entries([['emit_continuously', { emission_rate: lists.rate ?? 10 }]]),
    renderers: entries([['render_animated_sprites', lists.renderer ?? {}]]),
  };
}

function instantiate(def: UnusualSystemDef, cp = new ControlPoint(null)) {
  return new SystemInstance('test', def, 100, () => cp, () => new ControlPoint(null), {}, [], (point) => point);
}

function attribute(instance: SystemInstance, name: string): number[] {
  assert.ok(instance.object);
  return Array.from(instance.object.geometry.getAttribute(name).array);
}

function close(actual: number[], expected: number[], epsilon = 1e-4) {
  expected.forEach((value, i) => assert.ok(Math.abs(actual[i] - value) < epsilon, `expected ${expected}, got ${actual.slice(0, expected.length)}`));
}

const offset = (x: number, y: number, z: number): Functions[number] => ['Position Modify Offset Random', { 'offset min': [x, y, z], 'offset max': [x, y, z] }];

test('Twist Around Axis pushes along the Source-handed tangent', () => {
  // Source (10, 0, 0) around +z: z x x = +y in Source, which is scene +z.
  const twist = instantiate(system({ inits: [offset(10, 0, 0)], ops: [['Movement Basic']], forces: [['twist around axis', { 'amount of force': 100, 'twist axis': [0, 0, 1] }]] }));
  twist.update(0.1);
  close(attribute(twist, 'position'), [10, 0, 1]);
});

test('Pull Towards Control Point is amount / distance^falloff toward the point', () => {
  const pull = instantiate(system({ inits: [offset(10, 0, 0)], ops: [['Movement Basic']], forces: [['Pull towards control point', { 'amount of force': 1000, 'falloff power': 1 }]] }));
  pull.update(0.1);
  close(attribute(pull, 'position'), [9, 0, 0]);
});

test('Rotation Yaw Flip Random mirrors the sprite instead of rolling it', () => {
  const flipped = instantiate(system({ inits: [['Rotation Random', { rotation_initial: 90 }], ['Rotation Yaw Flip Random', { 'Flip Percentage': 1 }]] }));
  flipped.update(0.1);
  close(attribute(flipped, 'aRotation'), [Math.PI / 2]);
  close(attribute(flipped, 'aYaw'), [Math.PI]);
});

test('Remap Initial Scalar replaces the rotation set before it', () => {
  const remapped = instantiate(system({
    inits: [
      ['Rotation Random', { rotation_initial: 30 }],
      ['Remap Initial Scalar', { 'input field': 8, 'output field': 4, 'input minimum': 0, 'input maximum': 1, 'output minimum': 0, 'output maximum': 90 }],
    ],
  }));
  remapped.update(0.5);
  close(attribute(remapped, 'aRotation'), [Math.PI / 4]);
});

test('Velocity Noise sends particles spawned together the same way', () => {
  const noise = instantiate(system({ rate: 20, inits: [['Velocity Noise', { 'output minimum': [-4, -5, -5], 'output maximum': [4, 5, 5] }]], ops: [['Movement Basic']] }));
  noise.update(0.1);
  const position = attribute(noise, 'position');
  assert.ok(Math.hypot(...position.slice(0, 3)) > 1e-3, 'the particle moved');
  close(position.slice(3), position.slice(0, 3));
});

test('Movement Lock to Control Point carries older particles, not one born this tick', () => {
  const cp = new ControlPoint(null);
  cp.prime();
  const locked = instantiate(system({ ops: [['Movement Lock to Control Point']] }), cp);
  const move = (y: number) => {
    cp.worldPos.set(0, y, 0);
    cp.beginFrame(0.1);
    locked.update(0.1);
    cp.endFrame();
  };
  move(10);
  close(attribute(locked, 'position'), [0, 10, 0]);
  move(15);
  // The first follows from 10 to 15; the second spawns at 15 and stays there.
  close(attribute(locked, 'position'), [0, 15, 0, 0, 15, 0]);
});

test('Set Control Point Positions keeps a point it overwrites at one offset', () => {
  const shifted = instantiate(system({ ops: [['Set Control Point Positions', { 'First Control Point Number': 0, 'First Control Point Location': [3, 0, 0] }]] }));
  for (let tick = 0; tick < 3; tick++) shifted.update(0.1);
  // The first spawns before the operator has run, the others at the moved point.
  close(attribute(shifted, 'position'), [0, 0, 0, 3, 0, 0, 3, 0, 0]);
});

test('orientation_type 3 draws quads facing along the control point, other types draw points', () => {
  const facing = instantiate(system({ renderer: { orientation_type: 0 } }));
  assert.ok(facing.object instanceof THREE.Points);

  const cp = new ControlPoint(null);
  cp.worldQuat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  const fixed = instantiate(system({ renderer: { orientation_type: 3, 'orientation control point': 0 } }), cp);
  fixed.update(0.1);
  assert.ok(fixed.object instanceof THREE.Mesh);
  const uniforms = (fixed.object.material as THREE.ShaderMaterial).uniforms;
  const normal = new THREE.Vector3().crossVectors(uniforms.uAxisX.value as THREE.Vector3, uniforms.uAxisY.value as THREE.Vector3);
  close(normal.toArray(), [0, 1, 0]);
  // Four corners share the particle's center and size.
  close(attribute(fixed, 'aSize'), [10, 10, 10, 10, 0]);
});
