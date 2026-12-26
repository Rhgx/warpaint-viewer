import * as THREE from 'three';
import type { ParsedConstraint } from './parse';
import type { ControlPoint } from './controlPoint';

interface ConstrainedParticle {
  age: number;
  pos: THREE.Vector3;
}

const tmpPath = new THREE.Vector3();

// Source's path can also bend and vary its distance limits along the way. The weapon effects all
// use a straight path with one limit.
export function applyParticleConstraints(
  particle: ConstrainedParticle,
  constraints: readonly ParsedConstraint[],
  getControlPoint: (index: number) => ControlPoint,
) {
  for (const constraint of constraints) {
    const start = getControlPoint(constraint.startCp);
    const end = getControlPoint(constraint.endCp);
    const progress = THREE.MathUtils.clamp(particle.age / constraint.travelTime, 0, 1);
    tmpPath.copy(start.worldPos).lerp(end.worldPos, progress);
    particle.pos.sub(tmpPath).clampLength(0, constraint.maxDistance).add(tmpPath);
  }
}
