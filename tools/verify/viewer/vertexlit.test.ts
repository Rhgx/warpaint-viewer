import assert from 'node:assert/strict';
import * as THREE from 'three';
import { test } from 'vitest';

import { installTf2VertexLit } from '../../../src/viewer/shaders/vertexlit';

// Each patch replaces text inside three's own chunks, so a three update can turn one into a silent no-op.
test('every patch to the phong shader finds its text', () => {
  const shader = { fragmentShader: THREE.ShaderLib.phong.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
  installTf2VertexLit(shader);
  for (const patched of [
    'return pow( tf2Cone, uTf2SpotFalloff );',
    'mapN = mix( mapN, vec3( 0.0, 0.0, 1.0 ), uTf2BaseAlphaPhongMask );',
    'float tf2RimMask;',
    'vec3 irradiance = directLight.color * mix( vec3( tf2DiffuseScalar ), tf2Warp, uTf2UseLightwarp );',
    'reflectedLight.directDiffuse += irradiance * material.diffuseColor;',
    'reflectedLight.directSpecular += max( tf2Specular, tf2Rim );',
    'vec3 outgoingLight = tf2LitDiffuse',
    'outgoingLight += tf2Env * uTf2EnvTint * tf2EnvMask;',
  ]) assert.ok(shader.fragmentShader.includes(patched), patched);
});
