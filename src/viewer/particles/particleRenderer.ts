import * as THREE from 'three';

export const particlePointScale = { value: 600 };

export function setParticlePointScale(pixelHeight: number) {
  particlePointScale.value = Math.max(1, pixelHeight) * 0.5;
}

// Screen-aligned sprites as GL points. A point cannot turn, so it is drawn sqrt(2) larger and the
// fragment shader rolls the sprite inside it, keeping the quad's corners. The yaw turns the rolled
// quad about the view's up axis: cos(yaw) of its width on screen, mirrored at 180.
export const PARTICLE_VERTEX = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
attribute float aFrame;
attribute float aRotation;
attribute float aYaw;
attribute vec4 aUvRect;
uniform float uPointScale;
varying float vAlpha;
varying vec3 vColor;
varying float vFrame;
varying float vRotation;
varying float vYawScale;
varying vec4 vUvRect;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vFrame = aFrame;
  vRotation = aRotation;
  vYawScale = cos( aYaw );
  vUvRect = aUvRect;
  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = 1.41421356 * aSize * uPointScale * projectionMatrix[1][1] / gl_Position.w;
}
`;

// Draws the sprite at pc (0..1, y down), from a strip frame or a sheet rect.
const DRAW_SPRITE = /* glsl */ `
uniform sampler2D uMap;
uniform float uFrames;
varying float vAlpha;
varying vec3 vColor;
varying float vFrame;
varying vec4 vUvRect;
void drawSprite( vec2 pc ) {
  float raw = 1.0 - pc.y;
  float frame = clamp( floor( vFrame + 0.5 ), 0.0, uFrames - 1.0 );
  vec2 uv = vec2( pc.x, ( raw + ( uFrames - 1.0 - frame ) ) / uFrames );
  uv = mix( vUvRect.xy, vUvRect.zw, uv );
  vec4 tex = texture2D( uMap, uv );
  float a = tex.a * vAlpha;
  if ( a < 0.004 ) discard;
  gl_FragColor = vec4( tex.rgb * vColor, a );
  #include <colorspace_fragment>
}
`;

export const PARTICLE_FRAGMENT = /* glsl */ `
${DRAW_SPRITE}
varying float vRotation;
varying float vYawScale;
void main() {
  if ( abs( vYawScale ) < 1e-3 ) discard;
  vec2 pc = ( gl_PointCoord - 0.5 ) * 1.41421356;
  pc.x /= vYawScale;
  float cr = cos( vRotation );
  float sr = sin( vRotation );
  pc = vec2( cr * pc.x - sr * pc.y, sr * pc.x + cr * pc.y ) + 0.5;
  if ( pc.x < 0.0 || pc.x > 1.0 || pc.y < 0.0 || pc.y > 1.0 ) discard;
  drawSprite( pc );
}
`;

// Sprites with a fixed orientation, as world-space quads in the plane of uAxisX and uAxisY. The
// roll turns the quad within its plane.
export const ORIENTED_VERTEX = /* glsl */ `
attribute vec2 aCorner;
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
attribute float aFrame;
attribute float aRotation;
attribute vec4 aUvRect;
uniform vec3 uAxisX;
uniform vec3 uAxisY;
varying float vAlpha;
varying vec3 vColor;
varying float vFrame;
varying vec4 vUvRect;
varying vec2 vCoord;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vFrame = aFrame;
  vUvRect = aUvRect;
  vCoord = vec2( aCorner.x * 0.5 + 0.5, 0.5 - aCorner.y * 0.5 );
  vec4 world = modelMatrix * vec4( position, 1.0 );
  float c = cos( aRotation );
  float s = sin( aRotation );
  vec2 k = vec2( c * aCorner.x - s * aCorner.y, s * aCorner.x + c * aCorner.y ) * aSize * 0.5;
  world.xyz += uAxisX * k.x + uAxisY * k.y;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const ORIENTED_FRAGMENT = /* glsl */ `
${DRAW_SPRITE}
varying vec2 vCoord;
void main() {
  drawSprite( vCoord );
}
`;

export function applyAdditiveBlending(material: THREE.ShaderMaterial) {
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneFactor;
  material.blendEquationAlpha = THREE.AddEquation;
  material.blendSrcAlpha = THREE.ZeroFactor;
  material.blendDstAlpha = THREE.OneFactor;
}
