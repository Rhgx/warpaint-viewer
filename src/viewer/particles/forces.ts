// The forces Movement Basic adds to its acceleration.
import * as THREE from 'three';

import type { ControlPoint } from './controlPoint';
import type { ParsedForce } from './parse';

const toPoint = new THREE.Vector3();
const axis = new THREE.Vector3();
const tangent = new THREE.Vector3();

// Adds one force on a particle at `pos` to `out` (scene units per second squared).
export function addForce(out: THREE.Vector3, force: ParsedForce, pos: THREE.Vector3, cp: ControlPoint) {
  toPoint.subVectors(cp.worldPos, pos);
  if (force.kind === 'pull') {
    // C_OP_AttractToControlPoint: amount / distance^falloff toward the control point. The distance
    // is floored at one unit so a particle on the point does not explode.
    const distance = toPoint.length();
    if (distance < 1e-6) return;
    out.addScaledVector(toPoint, force.amount / Math.pow(Math.max(1, distance), force.falloff) / distance);
    return;
  }
  // C_OP_TwistAroundAxis: a constant push along axis x offset, the tangent of a circle around the
  // axis through the control point. The scene mirrors Source's axes, which flips every cross
  // product, so axis x toPoint (offset x axis) gives Source's sense.
  if (force.local) axis.set(force.axis[0], force.axis[1], force.axis[2]).applyQuaternion(cp.worldQuat);
  else axis.set(force.axis[0], force.axis[2], force.axis[1]);
  tangent.crossVectors(axis.normalize(), toPoint);
  const length = tangent.length();
  if (length >= 1e-6) out.addScaledVector(tangent, force.amount / length);
}
