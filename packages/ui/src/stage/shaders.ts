/**
 * GLSL ES 3.00 shaders for the WebGL2 `1280x720` premultiplied-alpha WA2 stage renderer.
 *
 * Coordinate convention:
 * - Stage space is top-left `(0, 0)` to bottom-right `(1280, 720)`.
 * - Uploaded images (`UNPACK_FLIP_Y_WEBGL = false`) have row 0 at `v = 0`.
 * - Offscreen FBOs (`fboCurrent`, `fboPrevious`) render with `y_ndc = 1 - 2*(stageY/720)`,
 *   so the top of the stage lies at GL texel `v = 1` (standard right-side-up FBO orientation).
 */

/** Blits a textured quad in stage space into an offscreen FBO. */
export const STAGE_BLIT_VERT = `#version 300 es
precision highp float;
in vec2 aUnitPos; // [0,1] x [0,1]
uniform vec4 uRect; // (x, y, width, height) in stage px
uniform vec2 uStageSize; // (1280, 720)
out vec2 vUv;
void main() {
  vec2 stagePos = uRect.xy + aUnitPos * uRect.zw;
  vec2 ndc = vec2(
    (stagePos.x / uStageSize.x) * 2.0 - 1.0,
    1.0 - (stagePos.y / uStageSize.y) * 2.0
  );
  vUv = aUnitPos;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

/**
 * Samples a premultiplied RGBA8 texture, optionally applies up to two `256x1` AMP LUTs
 * sequentially using `mix(straight, lut(straight), a)` on straight color (`AmpLut.kt:33-43`),
 * scales by sprite brightness (`bright / 128`), and re-premultiplies by `a * uAlpha`.
 */
export const STAGE_BLIT_FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
uniform sampler2D uLutA;
uniform sampler2D uLutB;
uniform int uUseLutA;
uniform int uUseLutB;
uniform float uBright;
uniform float uAlpha;
out vec4 fragColor;

vec3 sampleLut(sampler2D lut, vec3 c) {
  float r = texture(lut, vec2((clamp(c.r, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5)).r;
  float g = texture(lut, vec2((clamp(c.g, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5)).g;
  float b = texture(lut, vec2((clamp(c.b, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5)).b;
  return vec3(r, g, b);
}

void main() {
  vec4 tex = texture(uTex, vUv);
  float a = tex.a;
  if (a <= 0.0 || uAlpha <= 0.0) {
    discard;
  }
  if (uUseLutA == 0 && uUseLutB == 0) {
    vec3 rgb = min(tex.rgb * uBright, vec3(a));
    fragColor = vec4(rgb, a) * uAlpha;
    return;
  }
  vec3 straight = clamp(tex.rgb / max(a, 1e-5), 0.0, 1.0);
  if (uUseLutA != 0) {
    straight = mix(straight, sampleLut(uLutA, straight), a);
  }
  if (uUseLutB != 0) {
    straight = mix(straight, sampleLut(uLutB, straight), a);
  }
  straight = clamp(straight * uBright, 0.0, 1.0);
  float outA = a * uAlpha;
  fragColor = vec4(straight * outA, outA);
}
`;

/** Full-viewport quad with optional shake offset in NDC (clipped by scissor to letterbox rect). */
export const STAGE_PRESENT_VERT = `#version 300 es
precision highp float;
in vec2 aUnitPos; // [0,1] x [0,1]
uniform vec2 uShakeNdc;
out vec2 vUv;
void main() {
  vUv = aUnitPos;
  vec2 ndc = aUnitPos * 2.0 - 1.0 + uShakeNdc;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

/**
 * Presents `uPrev` -> `uCurr` with `CUT` (0), `FADE` (1), or `MASK` (2) dissolve
 * (`softness = 0.25`, `p*(1+s)` ramp, `reverse`, `flipX`, `flipY`), followed by
 * `FB`/`F` brightness tint (`StageView.kt:320-324`).
 */
export const STAGE_PRESENT_FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uPrev;
uniform sampler2D uCurr;
uniform sampler2D uMask;
uniform int uMode; // 0 = CUT, 1 = FADE, 2 = MASK
uniform float uProgress;
uniform float uSoftness;
uniform int uReverse;
uniform int uFlipX;
uniform int uFlipY;
uniform vec3 uTintMul;
uniform vec3 uTintAdd;
out vec4 fragColor;

void main() {
  vec4 curr = texture(uCurr, vUv);
  vec3 col = curr.rgb;
  if (uMode == 1) {
    vec4 prev = texture(uPrev, vUv);
    col = mix(prev.rgb, curr.rgb, clamp(uProgress, 0.0, 1.0));
  } else if (uMode == 2) {
    vec4 prev = texture(uPrev, vUv);
    // Mask BMP was uploaded top-down (row 0 at v=0); FBO vUv.y=1 is top of stage.
    vec2 mUv = vec2(vUv.x, 1.0 - vUv.y);
    if (uFlipX != 0) mUv.x = 1.0 - mUv.x;
    if (uFlipY != 0) mUv.y = 1.0 - mUv.y;
    float grey = texture(uMask, mUv).r;
    float s = max(uSoftness, 1e-4);
    float ps = clamp(uProgress, 0.0, 1.0) * (1.0 + s);
    float alpha = (uReverse != 0)
      ? clamp((grey - 1.0 + ps) / s, 0.0, 1.0)
      : clamp((ps - grey) / s, 0.0, 1.0);
    col = mix(prev.rgb, curr.rgb, alpha);
  }
  vec3 tinted = clamp(col * uTintMul + uTintAdd, 0.0, 1.0);
  fragColor = vec4(tinted, 1.0);
}
`;

/** Soft circular snow flakes drawn via `gl.POINTS` in stage space. */
export const SNOW_VERT = `#version 300 es
precision highp float;
in vec4 aFlake; // (x, y, radius, alpha)
uniform vec2 uStageSize;
uniform vec2 uShakePx;
uniform float uPointScale;
out float vAlpha;
void main() {
  vec2 pos = aFlake.xy + uShakePx;
  vec2 ndc = vec2(
    (pos.x / uStageSize.x) * 2.0 - 1.0,
    1.0 - (pos.y / uStageSize.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = max(1.0, aFlake.z * 2.0 * uPointScale);
  vAlpha = aFlake.w;
}
`;

export const SNOW_FRAG = `#version 300 es
precision mediump float;
in float vAlpha;
out vec4 fragColor;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float dist = length(d);
  float edge = 1.0 - smoothstep(0.35, 0.5, dist);
  float a = vAlpha * edge;
  if (a <= 0.001) discard;
  fragColor = vec4(a, a, a, a);
}
`;

/** YUV420p movie frame blitting shader (BT.709 for HD >= 720p, BT.601 for SD < 720p). */
export const YUV420_VERT = `#version 300 es
precision highp float;
in vec2 aUnitPos; // [0,1] x [0,1]
out vec2 vUv;
void main() {
  // Flip V so top-down plane row 0 maps to top of viewport (NDC y = +1).
  vUv = vec2(aUnitPos.x, 1.0 - aUnitPos.y);
  gl_Position = vec4(aUnitPos * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const YUV420_FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTexY;
uniform sampler2D uTexU;
uniform sampler2D uTexV;
uniform int uUseBt709;
out vec4 fragColor;

void main() {
  float y = (texture(uTexY, vUv).r - 16.0 / 255.0) * (255.0 / 219.0);
  float u = (texture(uTexU, vUv).r - 128.0 / 255.0) * (255.0 / 224.0);
  float v = (texture(uTexV, vUv).r - 128.0 / 255.0) * (255.0 / 224.0);
  vec3 rgb;
  if (uUseBt709 != 0) {
    rgb = vec3(
      y + 1.5748 * v,
      y - 0.1873 * u - 0.4681 * v,
      y + 1.8556 * u
    );
  } else {
    rgb = vec3(
      y + 1.4020 * v,
      y - 0.3441 * u - 0.7141 * v,
      y + 1.7720 * u
    );
  }
  fragColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}
`;

/** Optional GPU `R8` glyph-atlas quad blit (`本体80.tga` / `袋影80.tga`). */
export const GLYPH_ATLAS_VERT = `#version 300 es
precision highp float;
in vec2 aUnitPos;
uniform vec4 uDstRect; // (x, y, w, h) in target px
uniform vec4 uSrcUv; // (u0, v0, uW, vH) in normalized atlas UV
uniform vec2 uViewportSize;
out vec2 vUv;
void main() {
  vec2 pos = uDstRect.xy + aUnitPos * uDstRect.zw;
  vec2 ndc = vec2(
    (pos.x / uViewportSize.x) * 2.0 - 1.0,
    1.0 - (pos.y / uViewportSize.y) * 2.0
  );
  vUv = uSrcUv.xy + aUnitPos * uSrcUv.zw;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

export const GLYPH_ATLAS_FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uAtlas; // R8 alpha coverage
uniform vec4 uColor; // straight RGBA
out vec4 fragColor;
void main() {
  float cov = texture(uAtlas, vUv).r;
  float a = cov * uColor.a;
  if (a <= 0.001) discard;
  fragColor = vec4(uColor.rgb * a, a);
}
`;
