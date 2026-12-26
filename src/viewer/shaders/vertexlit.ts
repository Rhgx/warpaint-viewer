import * as THREE from 'three';
import { SAMPLE_STICKER } from '../../compositor/shaders';
import type { Tf2Uniforms } from '../materialConfig';

// TF2's VertexLitGeneric/Skin controls, layered onto three's MeshPhongMaterial.
// Not a standalone shader: three compiles its phong program and this module rewrites
// pieces of it at the `#include <...>` markers. Three chunks patch lines inside three's
// own text, so the marker-to-source mapping lives here with the GLSL.
//
// Ports are noted against their SDK file (materialsystem/stdshaders). Every uniform
// must also be listed in createTf2Uniforms (materialConfig.ts).

/** Change this whenever the shader source below changes, or three reuses the stale program. */
export const TF2_VERTEXLIT_CACHE_KEY = 'tf2-vertexlit-v14';

const PARAMETERS = /* glsl */ `#include <common>
uniform float uTf2PhongEnabled, uTf2BaseAlphaPhongMask, uTf2NormalAlphaEnvMask;
uniform float uTf2PhongBoost, uTf2PhongExponent, uTf2PhongExponentFactor;
uniform float uTf2UseExponentMap, uTf2UseLightwarp, uTf2HalfLambert, uTf2AlbedoTint, uTf2UsePhongTint;
uniform float uTf2RimLight, uTf2RimExponent, uTf2RimBoost, uTf2RimMask;
uniform float uTf2SelfIllum, uTf2SelfIllumFresnel, uTf2UseSelfIllumMask;
uniform float uTf2AlphaTestRef;
uniform float uTf2Unlit, uTf2UnlitTwoTexture, uTf2Time;
uniform float uTf2Detail, uTf2DetailMode, uTf2DetailScale, uTf2DetailFactor;
uniform float uTf2SpotFalloff;
uniform float uTf2StickerPreview, uTf2StickerHasSpec, uTf2StickerBorder;
uniform sampler2D uTf2ExponentMap, uTf2LightwarpMap, uTf2SelfIllumMaskMap, uTf2DetailMap;
uniform sampler2D uTf2StickerMap, uTf2StickerSpecMap;
uniform vec3 uTf2PhongTint, uTf2Fresnel, uTf2SelfIllumTint, uTf2EnvTint, uTf2DetailTint;
uniform vec2 uTf2DetailScroll;
uniform vec2 uTf2StickerTl, uTf2StickerTr, uTf2StickerBl;
uniform vec4 uTf2SelfIllumFresnelParams;
uniform vec3 uTf2AmbientCube[6];
uniform mat3 uTf2AmbientBasis;
${SAMPLE_STICKER}
// common_ps_fxc.h TextureCombine, minus the modes needing ssbump inputs this viewer lacks.
// Mode numbers are the TCOMBINE_* values a VMT names in $detailblendmode.
vec4 tf2TextureCombine( vec4 baseColor, vec4 detailColor, float mode, float blendFactor ) {
  if ( mode == 7.0 ) { // MOD2X_SELECT_TWO_PATTERNS
    vec3 dc = vec3( mix( detailColor.r, detailColor.a, baseColor.a ) );
    baseColor.rgb *= mix( vec3( 1.0 ), 2.0 * dc, blendFactor );
  }
  if ( mode == 0.0 ) // RGB_EQUALS_BASE_x_DETAILx2
    baseColor.rgb *= mix( vec3( 1.0 ), 2.0 * detailColor.rgb, blendFactor );
  if ( mode == 1.0 ) // RGB_ADDITIVE
    baseColor.rgb += blendFactor * detailColor.rgb;
  if ( mode == 2.0 ) // DETAIL_OVER_BASE
    baseColor.rgb = mix( baseColor.rgb, detailColor.rgb, blendFactor * detailColor.a );
  if ( mode == 3.0 ) // FADE
    baseColor = mix( baseColor, detailColor, blendFactor );
  if ( mode == 4.0 ) { // BASE_OVER_DETAIL
    baseColor.rgb = mix( baseColor.rgb, detailColor.rgb, blendFactor * ( 1.0 - baseColor.a ) );
    baseColor.a = detailColor.a;
  }
  if ( mode == 8.0 ) // MULTIPLY
    baseColor = mix( baseColor, baseColor * detailColor, blendFactor );
  if ( mode == 9.0 ) // MASK_BASE_BY_DETAIL_ALPHA
    baseColor.a = mix( baseColor.a, baseColor.a * detailColor.a, blendFactor );
  return baseColor;
}
// Modes 5 and 6 leave the albedo alone and add to the lit diffuse, so a war paint's wear
// pass reads as light rather than a darker albedo.
vec3 tf2TextureCombinePostLighting( vec3 litBaseColor, vec4 detailColor, float mode, float blendFactor ) {
  if ( mode == 5.0 ) // RGB_ADDITIVE_SELFILLUM
    litBaseColor += blendFactor * detailColor.rgb;
  if ( mode == 6.0 ) { // RGB_ADDITIVE_SELFILLUM_THRESHOLD_FADE
    float f = blendFactor - 0.5;
    float fMult = ( f >= 0.0 ) ? 1.0 / blendFactor : 4.0 * blendFactor;
    float fAdd = ( f >= 0.0 ) ? 1.0 - fMult : -0.5 * fMult;
    litBaseColor += saturate( fMult * detailColor.rgb + fAdd );
  }
  return litBaseColor;
}
vec3 tf2AmbientLight( vec3 worldNormal ) {
  vec3 sourceNormal = normalize( uTf2AmbientBasis * worldNormal );
  vec3 n2 = sourceNormal * sourceNormal;
  return n2.x * uTf2AmbientCube[sourceNormal.x < 0.0 ? 1 : 0]
       + n2.y * uTf2AmbientCube[sourceNormal.y < 0.0 ? 3 : 2]
       + n2.z * uTf2AmbientCube[sourceNormal.z < 0.0 ? 5 : 4];
}`;

const SPECULAR_MASK = /* glsl */ `float tf2NormalAlpha = 1.0;
#ifdef USE_NORMALMAP
  tf2NormalAlpha = texture2D( normalMap, vNormalMapUv ).a;
#endif
float tf2SpecMask = mix( tf2NormalAlpha, diffuseColor.a, uTf2BaseAlphaPhongMask );
// skin_ps20b.fxc: fEnvMapMask = lerp( baseColor.a, fSpecMask, $normalmapalphaenvmapmask ).
// The skin path always masks by base alpha (the composited metal mask on warpaints).
float tf2EnvMask = mix( diffuseColor.a, tf2SpecMask, uTf2NormalAlphaEnvMask );
float specularStrength = uTf2PhongEnabled * uTf2PhongBoost * tf2SpecMask;`;

// Compositor targets stay raw RGBA8 so pooled targets keep their GPU format. Decode only
// the RGB (sRGB-encoded) here; alpha stays the Source phong/environment mask.
const BASE_AND_DETAIL = /* glsl */ `#ifdef USE_MAP
  vec4 sampledDiffuseColor = sRGBTransferEOTF( texture2D( map, vMapUv ) );
  if ( uTf2StickerPreview > 0.5 ) {
    mat2 axes = mat2( uTf2StickerTr - uTf2StickerTl, uTf2StickerBl - uTf2StickerTl );
    if ( abs( determinant( axes ) ) > 0.00000001 ) {
      mat2 toSticker = inverse( axes );
      // The composite covers one 0..1 square that the weapon repeats, and past its placement a
      // sticker clamps or repeats as its texture says. Unwrapped gradients keep the seam sharp.
      vec2 stickerUv = toSticker * ( fract( vMapUv ) - uTf2StickerTl );
      vec2 stickerDx = toSticker * dFdx( vMapUv );
      vec2 stickerDy = toSticker * dFdy( vMapUv );
      vec4 sticker = sampleSticker( uTf2StickerMap, stickerUv, stickerDx, stickerDy, uTf2StickerBorder );
      float alpha = sticker.a;
      vec3 stickerColor = sRGBTransferEOTF( vec4( sticker.rgb, 1.0 ) ).rgb;
      float stickerSpec = mix( 0.0, sampleSticker( uTf2StickerSpecMap, stickerUv, stickerDx, stickerDy, 0.0 ).r, uTf2StickerHasSpec );
      sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, stickerColor, alpha );
      sampledDiffuseColor.a = mix( sampledDiffuseColor.a, stickerSpec, alpha );
    }
  }
  diffuseColor *= sampledDiffuseColor;
#endif
// $detail, sampled at base UV * $detailscale (BaseVSShader's scaled transform). Kept in
// scope because modes 5 and 6 need it again after lighting.
vec4 tf2DetailColor = vec4( 1.0 );
#ifdef USE_MAP
if ( uTf2Detail > 0.0 ) {
  vec2 tf2DetailUv = vMapUv * uTf2DetailScale + fract( uTf2Time * uTf2DetailScroll );
  vec4 tf2DetailTexel = texture2D( uTf2DetailMap, tf2DetailUv );
  // vertexlitgeneric_dx9_helper.cpp loads $detail with TEXTUREFLAGS_SRGB for
  // every blend mode except Mod2X, which reads it raw. UnlitTwoTexture loads
  // both textures as sRGB and multiplies them directly.
  tf2DetailColor = uTf2UnlitTwoTexture > 0.5 || uTf2DetailMode != 0.0
    ? sRGBTransferEOTF( tf2DetailTexel ) : tf2DetailTexel;
  tf2DetailColor.rgb *= uTf2DetailTint;
  if ( uTf2UnlitTwoTexture > 0.5 ) {
    diffuseColor.rgb *= tf2DetailColor.rgb;
    diffuseColor.a = 1.0;
  } else {
    diffuseColor = tf2TextureCombine( diffuseColor, tf2DetailColor, uTf2DetailMode, uTf2DetailFactor );
  }
}
#endif`;

// Source's alpha test is a plain compare, run here against a uniform so switching it on
// needs no recompile. three's chunk would antialias with smoothstep(alphaTest,
// alphaTest + fwidth(a), a), and fwidth is zero on a flat war paint, which would snap
// every fragment opaque. So the compare keeps alpha, and survivors are blended by it.
const ALPHA_TEST = /* glsl */ `if ( uTf2AlphaTestRef > 0.0 && diffuseColor.a < uTf2AlphaTestRef ) discard;`;

const PHONG_MATERIAL = /* glsl */ `BlinnPhongMaterial material;
material.diffuseColor = diffuseColor.rgb;
vec4 tf2Exp = vec4( 1.0 );
#ifdef USE_MAP
  tf2Exp = texture2D( uTf2ExponentMap, vMapUv );
#endif
vec3 tf2MappedTint = mix( vec3( 1.0 ), diffuseColor.rgb, tf2Exp.g * uTf2AlbedoTint );
material.specularColor = mix( tf2MappedTint, uTf2PhongTint, uTf2UsePhongTint );
material.specularShininess = max( 1.0, mix( uTf2PhongExponent, 1.0 + uTf2PhongExponentFactor * tf2Exp.r, uTf2UseExponentMap ) );
material.specularStrength = specularStrength;
material.tf2RimMask = mix( 1.0, tf2Exp.a, uTf2RimMask );`;

// three assembles the final colour on one line inside <opaque_fragment>, so
// this replaces that statement rather than an include.
const OUTGOING_LIGHT_MARKER = 'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular + totalEmissiveRadiance;';

const OUTGOING_LIGHT = /* glsl */ `vec3 tf2AmbientWorldNormal = normalize( transformNormalByInverseViewMatrix( normal, viewMatrix ) );
vec3 tf2AmbientDiffuse = diffuseColor.rgb * tf2AmbientLight( tf2AmbientWorldNormal );
vec3 tf2WorldEyeDir = normalize( transformNormalByInverseViewMatrix( geometryViewDir, viewMatrix ) );
float tf2AmbientFacing = 1.0 - saturate( dot( tf2AmbientWorldNormal, tf2WorldEyeDir ) );
float tf2AmbientRimFresnel = tf2AmbientFacing * tf2AmbientFacing;
tf2AmbientRimFresnel *= tf2AmbientRimFresnel;
float tf2AmbientRimMask = material.tf2RimMask * tf2AmbientRimFresnel * uTf2RimLight;
vec3 tf2AmbientRim = tf2AmbientLight( tf2WorldEyeDir ) * uTf2RimBoost
  * saturate( tf2AmbientRimMask * tf2AmbientWorldNormal.y ) * material.specularColor;
// skin_ps20b.fxc blends lit diffuse toward an albedo-colored self-illumination target by
// base alpha and a view-facing Fresnel mask. Macaw overrides use it as their colored sheen.
float tf2SelfIllumFacing = saturate( dot( geometryNormal, geometryViewDir ) );
float tf2SelfIllumFresnelMask = saturate(
  pow( tf2SelfIllumFacing, uTf2SelfIllumFresnelParams.z ) * uTf2SelfIllumFresnelParams.x
  + uTf2SelfIllumFresnelParams.y
);
tf2SelfIllumFresnelMask = mix( 1.0, tf2SelfIllumFresnelMask, uTf2SelfIllumFresnel );
// vMapUv only exists when the material has a map; before the first composite
// lands the shader compiles without one, so guard the separate-mask sample.
#ifdef USE_MAP
float tf2SeparateSelfIllumMask = texture2D( uTf2SelfIllumMaskMap, vMapUv ).r;
#else
float tf2SeparateSelfIllumMask = 0.0;
#endif
float tf2BaseSelfIllumMask = mix( diffuseColor.a, tf2SeparateSelfIllumMask, uTf2UseSelfIllumMask );
float tf2SelfIllumMask = uTf2SelfIllum * tf2BaseSelfIllumMask * tf2SelfIllumFresnelMask;
float tf2SelfIllumBrightness = mix( 1.0, uTf2SelfIllumFresnelParams.w, uTf2SelfIllumFresnel );
vec3 tf2LitDiffuse = uTf2Unlit > 0.5
  ? diffuseColor.rgb : reflectedLight.directDiffuse + tf2AmbientDiffuse;
// vertexlit_and_unlit_generic_ps2x.fxc combines the detail texture into the
// lit diffuse before self-illumination and before specular is added.
if ( uTf2Detail > 0.0 && uTf2Unlit <= 0.5 ) {
  tf2LitDiffuse = tf2TextureCombinePostLighting( tf2LitDiffuse, tf2DetailColor, uTf2DetailMode, uTf2DetailFactor );
}
tf2LitDiffuse = mix(
  tf2LitDiffuse,
  diffuseColor.rgb * uTf2SelfIllumTint * tf2SelfIllumBrightness,
  tf2SelfIllumMask
);
vec3 outgoingLight = tf2LitDiffuse + reflectedLight.directSpecular
  + reflectedLight.indirectSpecular + tf2AmbientRim + totalEmissiveRadiance;`;

const ENVIRONMENT_MAP = /* glsl */ `#ifdef USE_ENVMAP
  vec3 tf2CameraToFrag = isOrthographic
    ? normalize( vec3( -viewMatrix[0][2], -viewMatrix[1][2], -viewMatrix[2][2] ) )
    : normalize( vWorldPosition - cameraPosition );
  vec3 tf2WorldNormal = transformNormalByInverseViewMatrix( normal, viewMatrix );
  vec3 tf2ReflectVec = reflect( tf2CameraToFrag, tf2WorldNormal );
  vec3 tf2Env = textureCube( envMap, envMapRotation * tf2ReflectVec ).rgb;
  outgoingLight += tf2Env * uTf2EnvTint * tf2EnvMask;
#endif`;

/** Whole-chunk substitutions, applied in order. */
const CHUNKS: readonly [marker: string, source: string][] = [
  ['#include <common>', PARAMETERS],
  ['#include <specularmap_fragment>', SPECULAR_MASK],
  ['#include <map_fragment>', BASE_AND_DETAIL],
  ['#include <alphatest_fragment>', ALPHA_TEST],
  ['#include <lights_phong_fragment>', PHONG_MATERIAL],
  [OUTGOING_LIGHT_MARKER, OUTGOING_LIGHT],
  ['#include <envmap_fragment>', ENVIRONMENT_MAP],
];

/** Flattens the sampled tangent normal when base alpha already carries the phong mask. */
function normalFragmentMaps(): string {
  return THREE.ShaderChunk.normal_fragment_maps
    .replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale;\n\tmapN = mix( mapN, vec3( 0.0, 0.0, 1.0 ), uTf2BaseAlphaPhongMask );')
    .replace('normal = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', 'normal = mix( texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0, vec3( 0.0, 0.0, 1.0 ), uTf2BaseAlphaPhongMask );');
}

/**
 * Source's direct lighting in place of three's: half-lambert or lightwarp diffuse, and a
 * reflection-vector specular with a Fresnel ramp that the rim light competes with.
 * Patched into three's chunk because the surrounding light loop stays.
 */
function lightsPhongPars(): string {
  return THREE.ShaderChunk.lights_phong_pars_fragment
    .replace('float specularStrength;\n', 'float specularStrength;\n\tfloat tf2RimMask;\n')
    .replace(
      'vec3 irradiance = dotNL * directLight.color;',
      `float tf2Half = saturate( dot( geometryNormal, directLight.direction ) * 0.5 + 0.5 );
\tfloat tf2DiffuseScalar = mix( dotNL, tf2Half * tf2Half, uTf2HalfLambert );
\tvec3 tf2Warp = 2.0 * texture2D( uTf2LightwarpMap, vec2( mix( dotNL, tf2Half, uTf2HalfLambert ), 0.5 ) ).rgb;
\tvec3 irradiance = directLight.color * mix( vec3( tf2DiffuseScalar ), tf2Warp, uTf2UseLightwarp );`,
    )
    .replace(
      'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
      'reflectedLight.directDiffuse += irradiance * material.diffuseColor;',
    )
    .replace(
      'reflectedLight.directSpecular += irradiance * BRDF_BlinnPhong( directLight.direction, geometryViewDir, geometryNormal, material.specularColor, material.specularShininess ) * material.specularStrength;',
      `float tf2NdotV = saturate( dot( geometryNormal, geometryViewDir ) );
\tfloat tf2Facing = 1.0 - tf2NdotV; tf2Facing *= tf2Facing;
\tfloat tf2Fresnel = tf2Facing > 0.5
\t\t? mix( uTf2Fresnel.y, uTf2Fresnel.z, 2.0 * tf2Facing - 1.0 )
\t\t: mix( uTf2Fresnel.x, uTf2Fresnel.y, 2.0 * tf2Facing );
\tvec3 tf2Reflect = reflect( -geometryViewDir, geometryNormal );
\tfloat tf2LdotR = saturate( dot( tf2Reflect, directLight.direction ) );
\tvec3 tf2Specular = directLight.color * dotNL * pow( tf2LdotR, material.specularShininess )
\t\t* material.specularColor * material.specularStrength * tf2Fresnel;
\tfloat tf2RimFacing = tf2Facing * tf2Facing;
\tvec3 tf2Rim = directLight.color * dotNL * pow( tf2LdotR, max( uTf2RimExponent, 0.001 ) )
\t\t* material.specularColor * tf2RimFacing * material.tf2RimMask * uTf2RimLight;
\treflectedLight.directSpecular += max( tf2Specular, tf2Rim );`,
    );
}

/** common_vs_fxc.h VertexAttenInternal: the linear cone term raised to the light's falloff exponent. */
function lightsParsBegin(): string {
  return THREE.ShaderChunk.lights_pars_begin.replace(
    'return smoothstep( coneCosine, penumbraCosine, angleCosine );',
    `if ( uTf2SpotFalloff > 0.0 ) {
\t\tfloat tf2Cone = saturate( ( angleCosine - coneCosine ) / max( penumbraCosine - coneCosine, 1e-6 ) );
\t\treturn pow( tf2Cone, uTf2SpotFalloff );
\t}
\treturn smoothstep( coneCosine, penumbraCosine, angleCosine );`,
  );
}

/** Rewrites a freshly generated phong fragment shader into the TF2 one. */
export function installTf2VertexLit(shader: THREE.WebGLProgramParametersWithUniforms): void {
  for (const [marker, source] of CHUNKS) {
    shader.fragmentShader = shader.fragmentShader.replace(marker, source);
  }
  shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', normalFragmentMaps());
  shader.fragmentShader = shader.fragmentShader.replace('#include <lights_phong_pars_fragment>', lightsPhongPars());
  shader.fragmentShader = shader.fragmentShader.replace('#include <lights_pars_begin>', lightsParsBegin());
}

/** Compiles a material with the TF2 shader. The suffix keeps its program apart from materials that patch the shader further. */
export function applyTf2VertexLit(material: THREE.Material, uniforms: Tf2Uniforms, keySuffix = ''): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    installTf2VertexLit(shader);
  };
  material.customProgramCacheKey = () => `${TF2_VERTEXLIT_CACHE_KEY}${keySuffix}`;
}
