// GLSL for the compositor: one uber fragment shader covering every combine op from
// compositor_ps2x.fxc. Modes mirror ECombineOperation, plus TEXTURE for texture_lookup
// leaves and stage output transforms.

export const MODE_MULTIPLY = 0;
export const MODE_ADD = 1;
export const MODE_LERP = 2;
export const MODE_SELECT = 3;
export const MODE_BLEND = 6;
export const MODE_TEXTURE = 10; // sample with UV transform + AdjustLevels
// Editor-only pass: isolated RGBA artwork for a selector-writing group sticker. Not in ECombineOperation.
export const MODE_GROUP_STICKER_ARTWORK = 11;

// RawShaderMaterial: three injects nothing, so declare the geometry attributes.
export const VERT = /* glsl */ `
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Samples a sticker as the game does. It drops mips under 32 px, and Valve relies on that: an unused
 * sticker is shrunk to 0.001 of the composite, where a smaller mip's edge would tint the whole weapon.
 * WebGL has no border addressing, so `border` fades a clamped texture out over the half texel past its
 * edge, which is what filtering against a transparent border gives.
 */
export const SAMPLE_STICKER = /* glsl */ `
vec4 sampleSticker(sampler2D map, vec2 uvc, vec2 dx, vec2 dy, float border) {
  vec2 size = vec2(textureSize(map, 0));
  float footprint = max(length(dx * size), length(dy * size));
  float limit = min(1.0, min(size.x, size.y) / 32.0 / max(footprint, 1e-6));
  vec4 color = textureGrad(map, uvc, dx * limit, dy * limit);
  if (border < 0.5) return color;
  vec2 texels = size / max(1.0, footprint * limit);
  vec2 cover = clamp(uvc * texels + 0.5, 0.0, 1.0) * clamp((1.0 - uvc) * texels + 0.5, 0.0, 1.0);
  return color * cover.x * cover.y;
}
`;

// Source enables sRGB reads and writes around almost every pass. Shader math is linear, but
// the 8-bit intermediate targets hold sRGB values; quantizing linear RGB visibly darkens wear.
// AdjustLevels replicates the fxc: levels applied in sRGB space, as TF2 does.
export const FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform int  uMode;
uniform sampler2D uTex0;
uniform sampler2D uTex1;
uniform sampler2D uTex2;
uniform sampler2D uTex3;
uniform vec3 uAdjust0; // black, white, gamma
uniform vec3 uAdjust1;
uniform vec3 uAdjust2;
uniform vec3 uAdjust3;
uniform float uSrgb0;
uniform float uSrgb1;
uniform float uSrgb2;
uniform float uSrgb3;
uniform mat3 uUv0;
uniform mat3 uUv1;
uniform mat3 uUv2;
uniform mat3 uUv3;
uniform float uSelect[16];  // select group ids pre-scaled by 1/16 (cFac)
uniform int uNumSelect;
uniform vec2 uDestTl;       // sticker parallelogram corners in dest UV space
uniform vec2 uDestTr;
uniform vec2 uDestBl;
uniform float uStickerDetail; // this composite's size over the game's
uniform float uStickerBorder; // 1 for a texture that is transparent past its edges
uniform float uStickerBoxed; // 1 keeps a stand-in for a missing sticker inside its placement

vec3 srgb2lin(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}
vec3 lin2srgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

${SAMPLE_STICKER}
vec4 samp(sampler2D t, vec2 uvc, float srgb) {
  vec4 c = texture(t, uvc);
  if (srgb > 0.5) c.rgb = srgb2lin(c.rgb);
  return c;
}

void writeLinear(vec4 c) {
  fragColor = vec4(lin2srgb(clamp(c.rgb, 0.0, 1.0)), clamp(c.a, 0.0, 1.0));
}

// Photoshop levels as compositor_ps2x.fxc AdjustLevels. Degenerate ranges (white == black)
// threshold at the black point, as HLSL's saturate(inf/NaN) does; GLSL clamp(NaN) is
// undefined, so that is spelled out.
vec4 adjustLevels(vec4 src, vec3 bwg) {
  float black = bwg.x, white = bwg.y, gamma = bwg.z;
  if (black == 0.0 && white == 1.0 && gamma == 1.0) return src;
  vec4 s = vec4(lin2srgb(src.rgb), src.a); // ConvertLinearTosRGB leaves alpha
  vec4 pcg;
  if (white == black) {
    pcg = vec4(greaterThan(s, vec4(black))); // 1 where src > black, else 0
  } else {
    pcg = clamp((s - black) / (white - black), 0.0, 1.0);
  }
  vec4 g = pow(pcg, vec4(gamma));
  return clamp(vec4(srgb2lin(g.rgb), g.a), 0.0, 1.0);
}

void main() {
  if (uMode == ${MODE_GROUP_STICKER_ARTWORK}) {
    // tex0 is the selector before this sticker, tex1/2 the final paint with it forced to 0
    // and 1, tex3 the local sticker mask. Sampling the endpoints at the destination gives the
    // exact block without neighbouring pixels.
    vec2 destinationUv = uDestTl
      + (uDestTr - uDestTl) * vUv.x
      + (uDestBl - uDestTl) * vUv.y;
    vec4 mask = adjustLevels(samp(uTex3, vUv, uSrgb3), uAdjust3);
    if (mask.a <= 0.001) {
      fragColor = vec4(0.0);
      return;
    }
    float selectorBase = samp(uTex0, destinationUv, uSrgb0).r;
    float selector = mix(selectorBase, mask.r, mask.a);
    vec4 endpointZero = samp(uTex1, destinationUv, uSrgb1);
    vec4 endpointOne = samp(uTex2, destinationUv, uSrgb2);
    vec3 desired = mix(endpointZero.rgb, endpointOne.rgb, selector);
    // The selector blend already includes the mask's soft alpha, so the result is opaque
    // inside the mask and transparent outside it.
    writeLinear(vec4(desired, 1.0));
    return;
  }
  if (uMode == ${MODE_TEXTURE}) {
    vec2 uvc = (uUv0 * vec3(vUv, 1.0)).xy;
    writeLinear(adjustLevels(samp(uTex0, uvc, uSrgb0), uAdjust0));
    return;
  }
  if (uMode == ${MODE_SELECT}) {
    // fxc: fTestColor = round(byte * 255 / 16); constants are id * (1/16).
    // sampler0 read is linear (no sRGB decode) for select in compositor.cpp.
    float x = texture(uTex0, vUv).r;
    float testColor = floor(x * 255.0 / 16.0 + 0.5);
    bool matched = false;
    for (int i = 0; i < 16; ++i) {
      if (i >= uNumSelect) break;
      if (uSelect[i] != 0.0 && floor(uSelect[i] + 0.5) == testColor) matched = true;
    }
    writeLinear(matched ? vec4(1.0) : vec4(0.0));
    return;
  }
  if (uMode == ${MODE_MULTIPLY} || uMode == ${MODE_ADD}) {
    vec4 c0 = adjustLevels(samp(uTex0, (uUv0 * vec3(vUv, 1.0)).xy, uSrgb0), uAdjust0);
    vec4 c1 = adjustLevels(samp(uTex1, (uUv1 * vec3(vUv, 1.0)).xy, uSrgb1), uAdjust1);
    vec4 c2 = adjustLevels(samp(uTex2, (uUv2 * vec3(vUv, 1.0)).xy, uSrgb2), uAdjust2);
    vec4 c3 = adjustLevels(samp(uTex3, (uUv3 * vec3(vUv, 1.0)).xy, uSrgb3), uAdjust3);
    writeLinear(uMode == ${MODE_MULTIPLY} ? c0 * c1 * c2 * c3 : c0 + c1 + c2 + c3);
    return;
  }
  if (uMode == ${MODE_LERP}) {
    vec4 c0 = adjustLevels(samp(uTex0, (uUv0 * vec3(vUv, 1.0)).xy, uSrgb0), uAdjust0);
    vec4 c1 = adjustLevels(samp(uTex1, (uUv1 * vec3(vUv, 1.0)).xy, uSrgb1), uAdjust1);
    vec4 sel = adjustLevels(samp(uTex2, (uUv2 * vec3(vUv, 1.0)).xy, uSrgb2), uAdjust2);
    writeLinear(mix(c0, c1, sel.x)); // lerp(color0, color1, colSel.xxxx)
    return;
  }
  if (uMode == ${MODE_BLEND}) {
    // Sticker blend. tex0 = surface so far, tex1 = sticker mapped onto the
    // parallelogram TL/TR/BL, tex2 = the optional grayscale specular map.
    vec4 c0 = adjustLevels(samp(uTex0, (uUv0 * vec3(vUv, 1.0)).xy, uSrgb0), uAdjust0);
    vec2 U = uDestTr - uDestTl;
    vec2 V = uDestBl - uDestTl;
    float det = U.x * V.y - U.y * V.x;
    vec2 rel = vUv - uDestTl;
    float a = det != 0.0 ? ( rel.x * V.y - rel.y * V.x) / det : -1.0;
    float b = det != 0.0 ? (-rel.x * U.y + rel.y * U.x) / det : -1.0;
    // The fxc has no inside test: past its placement a sticker clamps, repeats or ends as its
    // texture says, so only a border or transparent edges keep it in place.
    float inside = step(0.0, a) * step(a, 1.0) * step(0.0, b) * step(b, 1.0);
    float covers = det == 0.0 ? 0.0 : mix(1.0, inside, uStickerBoxed);
    // a runs TL->TR and b runs TL->BL. Sources upload unflipped, so (a, b) samples the
    // sticker upright in the v-down composite space.
    vec2 stickerUv = vec2(a, b);
    // Past the placement a small composite uses the game's mip, or a blurred edge would tint the paint.
    float detail = mix(uStickerDetail, 1.0, inside);
    vec2 dx = dFdx(stickerUv) * detail;
    vec2 dy = dFdy(stickerUv) * detail;
    vec4 c1 = sampleSticker(uTex1, stickerUv, dx, dy, uStickerBorder);
    if (uSrgb1 > 0.5) c1.rgb = srgb2lin(c1.rgb);
    c1 = adjustLevels(c1, uAdjust1);
    float stickerSpec = sampleSticker(uTex2, stickerUv, dx, dy, 0.0).r;
    float alpha = c1.a * covers;
    vec3 col = (1.0 - alpha) * c0.rgb + alpha * c1.rgb;
    float spec = (1.0 - alpha) * c0.a + alpha * stickerSpec;
    writeLinear(vec4(col, spec));
    return;
  }
  writeLinear(vec4(0.0, 1.0, 0.0, 1.0)); // cErrColor
}
`;
