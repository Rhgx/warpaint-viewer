// Shader for the group sticker preview. It maps each mesh UV back to the sticker's local UV.
import * as THREE from 'three';
import { SAMPLE_STICKER } from '../../compositor/shaders';
import type { Tf2Uniforms } from '../materialConfig';

/** The placement uniforms are the weapon material's own, so both previews move together. */
export function createStickerPreviewMaterial(tf2Uniforms: Tf2Uniforms): THREE.ShaderMaterial {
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
      uStickerBorder: tf2Uniforms.uTf2StickerBorder,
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
      uniform float uStickerBorder;
      varying vec2 vStickerUv;

      ${SAMPLE_STICKER}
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
        mat2 axes = mat2(uStickerTr - uStickerTl, uStickerBl - uStickerTl);
        if (abs(determinant(axes)) < 0.00000001) discard;
        mat2 toSticker = inverse(axes);
        // Placed and wrapped as in vertexlit.ts.
        vec2 stickerUv = toSticker * (fract(vStickerUv) - uStickerTl);
        vec4 mask = adjustGroupMask(sampleSticker(uStickerMap, stickerUv, toSticker * dFdx(vStickerUv), toSticker * dFdy(vStickerUv), uStickerBorder));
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
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}
