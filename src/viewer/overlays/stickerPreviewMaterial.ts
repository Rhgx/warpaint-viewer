// Shader for the group sticker preview. It maps each mesh UV back to the sticker's local UV.
import * as THREE from 'three';
import type { Tf2Uniforms } from '../materialConfig';

/** The placement uniforms are the weapon material's own, so both previews move together. */
export function createStickerPreviewMaterial(side: THREE.Side, tf2Uniforms: Tf2Uniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uStickerMap: { value: null },
      uSelectorBase: { value: null },
      uEndpointZero: { value: null },
      uEndpointOne: { value: null },
      uGroupLevels: { value: new THREE.Vector3(0, 1, 1) },
      uStickerTl: tf2Uniforms.uTf2StickerTl,
      uStickerTr: tf2Uniforms.uTf2StickerTr,
      uStickerBl: tf2Uniforms.uTf2StickerBl,
      uStickerCenter: tf2Uniforms.uTf2StickerCenter,
    },
    vertexShader: `
      varying vec2 vStickerUv;
      void main() {
        vStickerUv = uv;
        #include <begin_vertex>
        #include <project_vertex>
      }
    `,
    fragmentShader: `
      #include <common>
      uniform sampler2D uStickerMap;
      uniform sampler2D uSelectorBase;
      uniform sampler2D uEndpointZero;
      uniform sampler2D uEndpointOne;
      uniform vec3 uGroupLevels;
      uniform vec2 uStickerTl;
      uniform vec2 uStickerTr;
      uniform vec2 uStickerBl;
      uniform vec2 uStickerCenter;
      varying vec2 vStickerUv;

      vec4 adjustGroupMask(vec4 source) {
        float black = uGroupLevels.x;
        float white = uGroupLevels.y;
        float gamma = uGroupLevels.z;
        vec4 normalized;
        if (white == black) {
          normalized = vec4(greaterThan(source, vec4(black)));
        } else {
          normalized = clamp((source - black) / (white - black), 0.0, 1.0);
        }
        return pow(normalized, vec4(gamma));
      }

      void main() {
        // Pick the nearest periodic copy first, so a compact decal can straddle the 0/1 seam.
        vec2 sourceUv = vStickerUv + floor(uStickerCenter - vStickerUv + vec2(0.5));
        vec2 axisX = uStickerTr - uStickerTl;
        vec2 axisY = uStickerBl - uStickerTl;
        vec2 local = sourceUv - uStickerTl;
        float determinant = axisX.x * axisY.y - axisX.y * axisY.x;
        if (abs(determinant) < 0.00000001) discard;
        vec2 stickerUv = vec2(
          (local.x * axisY.y - local.y * axisY.x) / determinant,
          (axisX.x * local.y - axisX.y * local.x) / determinant
        );
        if (stickerUv.x < 0.0 || stickerUv.x > 1.0 || stickerUv.y < 0.0 || stickerUv.y > 1.0) discard;
        vec4 mask = adjustGroupMask(texture2D(uStickerMap, stickerUv));
        if (mask.a <= 0.001) discard;
        float selectorBase = sRGBTransferEOTF(texture2D(uSelectorBase, vStickerUv)).r;
        float selector = mix(selectorBase, mask.r, mask.a);
        vec4 endpointZero = sRGBTransferEOTF(texture2D(uEndpointZero, vStickerUv));
        vec4 endpointOne = sRGBTransferEOTF(texture2D(uEndpointOne, vStickerUv));
        gl_FragColor = vec4(mix(endpointZero.rgb, endpointOne.rgb, selector), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side,
  });
}
