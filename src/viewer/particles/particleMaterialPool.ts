// Pooled particle ShaderMaterials, reused across effects so their shader programs stay compiled.
import * as THREE from 'three';

import {
  ORIENTED_FRAGMENT, ORIENTED_VERTEX, PARTICLE_FRAGMENT, PARTICLE_VERTEX, applyAdditiveBlending, particlePointScale,
} from './particleRenderer';
import { dotTexture } from './util';

// Disposing a material at teardown would drop its program to zero users, so the next
// effect would recompile the shader: a blocking compile on every weapon switch. Pooled
// materials keep the program alive.
const particleMaterialPool: THREE.ShaderMaterial[] = [];
const orientedMaterialPool: THREE.ShaderMaterial[] = [];

export function takeParticleMaterial(): THREE.ShaderMaterial {
  const material = particleMaterialPool.pop() ?? new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: dotTexture() },
      uFrames: { value: 1 },
      uPointScale: particlePointScale,
    },
    vertexShader: PARTICLE_VERTEX,
    fragmentShader: PARTICLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  });
  material.uniforms.uMap.value = dotTexture();
  material.uniforms.uFrames.value = 1;
  applyAdditiveBlending(material);
  material.needsUpdate = true;
  return material;
}

export function releaseParticleMaterial(material: THREE.ShaderMaterial) {
  particleMaterialPool.push(material);
}

export function takeOrientedMaterial(): THREE.ShaderMaterial {
  const material = orientedMaterialPool.pop() ?? new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: dotTexture() },
      uFrames: { value: 1 },
      uAxisX: { value: new THREE.Vector3() },
      uAxisY: { value: new THREE.Vector3() },
    },
    vertexShader: ORIENTED_VERTEX,
    fragmentShader: ORIENTED_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    // SpriteCard draws both faces: a flat sprite seen from behind is still visible.
    side: THREE.DoubleSide,
  });
  material.uniforms.uMap.value = dotTexture();
  material.uniforms.uFrames.value = 1;
  applyAdditiveBlending(material);
  material.needsUpdate = true;
  return material;
}

export function releaseOrientedMaterial(material: THREE.ShaderMaterial) {
  orientedMaterialPool.push(material);
}
