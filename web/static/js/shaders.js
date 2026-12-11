// GLSL ES 3.0 shaders of the renderer.
'use strict';

export const MAX_LIGHTS = 12;

export const worldVS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec2 aUV;
layout(location=2) in vec3 aN;
layout(location=3) in vec4 aT;
layout(location=4) in vec2 aLayer;
uniform mat4 uVP;
uniform vec3 uOffset;
uniform float uLayerOverride;
out vec3 vPos; out vec2 vUV; out vec3 vN; out vec3 vT; out vec3 vB;
flat out float vLayer; flat out float vFlags;
void main() {
  vec3 wp = aPos + uOffset;
  vPos = wp; vUV = aUV; vN = aN; vT = aT.xyz; vB = cross(aN, aT.xyz) * aT.w;
  vLayer = uLayerOverride >= 0.0 ? uLayerOverride : aLayer.x;
  vFlags = aLayer.y;
  gl_Position = uVP * vec4(wp, 1.0);
}`;

const lightingCommon = `
uniform sampler2D uLM;      // baked static light (rgb, hdr)
uniform sampler2D uLD;      // dominant light direction xz (rg), floor ambient occlusion (b)
uniform sampler2D uOcc;     // occupancy grid for dynamic shadows
uniform vec2 uMapSize;
uniform vec3 uCam;
uniform float uTime;
uniform vec3 uAmbient;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform int uNumLights;
uniform vec4 uLightPos[${MAX_LIGHTS}];
uniform vec4 uLightCol[${MAX_LIGHTS}];
uniform int uShadows;
uniform float uBrightness;

float shadowRay(vec3 p, vec3 lp) {
  if (uShadows == 0) return 1.0;
  vec2 a = p.xz, b = lp.xz;
  float d = distance(a, b);
  int n = int(clamp(d * 2.5, 1.0, 14.0));
  for (int i = 1; i < 15; i++) {
    if (i >= n) break;
    vec2 q = mix(a, b, float(i) / float(n));
    if (texture(uOcc, q / uMapSize).r > 0.5) return 0.0;
  }
  return 1.0;
}
float fogFactor(vec3 p) {
  float d = distance(uCam, p) * uFogDensity;
  return 1.0 - exp(-d * d);
}
`;

export const worldFS = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray uAlb, uNrm, uSpc, uEms;
uniform float uWallH;
uniform float uEmisBoost;
${lightingCommon}
in vec3 vPos; in vec2 vUV; in vec3 vN; in vec3 vT; in vec3 vB;
flat in float vLayer; flat in float vFlags;
out vec4 outColor;
void main() {
  vec2 uv = vUV;
  float liquid = step(0.5, vFlags);
  if (liquid > 0.5) {
    uv += vec2(sin(uTime * 0.7 + vPos.z * 2.1), cos(uTime * 0.6 + vPos.x * 1.7)) * 0.05 + vec2(uTime * 0.025, uTime * 0.018);
  }
  vec3 alb = texture(uAlb, vec3(uv, vLayer)).rgb;
  vec3 nm = texture(uNrm, vec3(uv, vLayer)).xyz * 2.0 - 1.0;
  vec3 N0 = normalize(vN);
  vec3 N = normalize(mat3(normalize(vT), normalize(vB), N0) * nm);
  vec4 sp = texture(uSpc, vec3(uv, vLayer));
  vec3 em = texture(uEms, vec3(uv, vLayer)).rgb;
  vec3 V = normalize(uCam - vPos);

  vec2 lmUV = (vPos.xz + N0.xz * 0.15) / uMapSize;
  vec3 lm = texture(uLM, lmUV).rgb;
  vec4 ld = texture(uLD, lmUV);
  vec2 dxz = ld.xy * 2.0 - 1.0;
  vec3 L = normalize(vec3(dxz.x, 0.75, dxz.y));
  float dirStrength = clamp(length(dxz) * 1.4, 0.0, 1.0);
  float ndl = max(dot(N, L), 0.0);
  float shade = mix(0.75, 0.3 + 0.95 * ndl, dirStrength);
  float gloss = mix(48.0, 10.0, sp.g);
  float specI = sp.r * 1.4;
  vec3 H = normalize(L + V);
  vec3 spec = lm * pow(max(dot(N, H), 0.0), gloss) * specI * dirStrength;
  vec3 light = uAmbient * (0.75 + 0.25 * N.y) + lm * shade;

  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uNumLights) break;
    vec3 dl = uLightPos[i].xyz - vPos;
    float dist = length(dl);
    float r = uLightPos[i].w;
    if (dist >= r) continue;
    float att = 1.0 - dist / r; att *= att;
    vec3 Ld = dl / max(dist, 1e-4);
    float nd = max(dot(N, Ld), 0.0);
    if (nd <= 0.0) continue;
    float sh = uLightCol[i].w > 0.5 ? shadowRay(vPos + N0 * 0.05, uLightPos[i].xyz) : 1.0;
    vec3 c = uLightCol[i].rgb * att * sh;
    light += c * nd;
    spec += c * pow(max(dot(N, normalize(Ld + V)), 0.0), gloss) * specI;
  }

  float ao = 1.0;
  if (abs(N0.y) < 0.5) {
    ao = mix(0.42, 1.0, smoothstep(0.0, 0.5, vPos.y)) * mix(0.6, 1.0, smoothstep(0.0, 0.35, uWallH - vPos.y));
  } else if (N0.y > 0.5) {
    ao = mix(0.45, 1.0, ld.b);
  } else {
    ao = mix(0.6, 1.0, ld.b) * 0.72;
  }
  vec3 col = (alb * light + spec) * ao * uBrightness;
  float pulse = liquid > 0.5 ? 0.8 + 0.35 * sin(uTime * 2.0 + vPos.x * 1.3 + vPos.z * 0.9) : 1.0;
  if (liquid > 0.5) {
    // fake reflection sheen on liquids
    float fres = pow(1.0 - max(dot(V, N0), 0.0), 4.0);
    col += uFogColor * fres * 2.0 + lm * fres * 0.6;
  }
  col += em * uEmisBoost * pulse;
  float f = fogFactor(vPos);
  outColor = vec4(mix(col, uFogColor, f), 1.0);
}`;

export const spriteVS = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 iA;   // x, y(bottom), z, width
layout(location=2) in vec4 iB;   // height, page, flags, alpha
layout(location=3) in vec4 iUV;  // u0 v0 u1 v1
layout(location=4) in vec4 iTint;// rgb tint, emissive multiplier
uniform mat4 uVP;
uniform vec3 uCamRight;
out vec2 vUV; out vec3 vPos; flat out float vPage; flat out float vFlags; out float vAlpha; flat out vec4 vTint;
void main() {
  float flags = iB.z;
  bool flatS = mod(flags, 2.0) >= 1.0;
  bool flipX = mod(floor(flags / 8.0), 2.0) >= 1.0;
  vec3 p;
  if (flatS) p = vec3(iA.x + aCorner.x * iA.w, iA.y + 0.012, iA.z + (aCorner.y - 0.5) * iB.x);
  else p = vec3(iA.x, iA.y, iA.z) + uCamRight * (aCorner.x * iA.w) + vec3(0.0, aCorner.y * iB.x, 0.0);
  float cx = flipX ? 0.5 - aCorner.x : aCorner.x + 0.5;
  vUV = vec2(mix(iUV.x, iUV.z, cx), mix(iUV.w, iUV.y, aCorner.y));
  vPos = p; vPage = iB.y; vFlags = flags; vAlpha = iB.w; vTint = iTint;
  gl_Position = uVP * vec4(p, 1.0);
}`;

export const spriteFS = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray uAtlas, uAtlasE;
uniform int uPass; // 0 opaque (alpha test), 1 translucent, 2 additive
${lightingCommon}
in vec2 vUV; in vec3 vPos; flat in float vPage; flat in float vFlags; in float vAlpha; flat in vec4 vTint;
out vec4 outColor;
void main() {
  vec4 t = texture(uAtlas, vec3(vUV, vPage));
  float a = t.a * vAlpha;
  if (uPass == 0) { if (t.a < 0.5) discard; }
  else if (a < 0.003) discard;
  vec3 alb = t.rgb / max(t.a, 1e-3) * vTint.rgb;
  vec3 em = texture(uAtlasE, vec3(vUV, vPage)).rgb * vTint.a;
  bool fullbright = mod(floor(vFlags / 2.0), 2.0) >= 1.0;
  vec3 col;
  if (fullbright) col = alb;
  else {
    vec2 lmUV = vPos.xz / uMapSize;
    vec3 light = uAmbient + texture(uLM, lmUV).rgb * 0.95;
    for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= uNumLights) break;
      vec3 dl = uLightPos[i].xyz - vPos;
      float dist = length(dl);
      float r = uLightPos[i].w;
      if (dist >= r) continue;
      float att = 1.0 - dist / r; att *= att;
      float sh = uLightCol[i].w > 0.5 ? shadowRay(vPos, uLightPos[i].xyz) : 1.0;
      light += uLightCol[i].rgb * att * sh * 0.9;
    }
    col = alb * light * uBrightness;
  }
  col += em;
  float f = fogFactor(vPos);
  col = mix(col, uFogColor, f);
  if (uPass == 0) outColor = vec4(col, 1.0);
  else if (uPass == 2) outColor = vec4(col * a * (1.0 - f), 0.0);
  else outColor = vec4(col * a, a);
}`;

export const fullVS = `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const skyFS = `#version 300 es
precision highp float;
uniform mat4 uInvVP;
uniform float uTime;
uniform int uKind; // 0 night, 1 hell
in vec2 vUV; out vec4 outColor;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
void main() {
  vec4 a = uInvVP * vec4(vUV * 2.0 - 1.0, 1.0, 1.0);
  vec4 b = uInvVP * vec4(vUV * 2.0 - 1.0, -1.0, 1.0);
  vec3 dir = normalize(a.xyz / a.w - b.xyz / b.w);
  float h = max(dir.y, 0.0);
  vec2 cp = dir.xz / (dir.y + 0.25) * 1.5;
  vec3 col;
  if (uKind == 1) {
    float c = fbm(cp + vec2(uTime * 0.05, uTime * 0.02));
    float c2 = fbm(cp * 2.3 - vec2(uTime * 0.08, 0.0));
    col = mix(vec3(0.35, 0.05, 0.02), vec3(1.3, 0.35, 0.08), smoothstep(0.35, 0.9, c * c2 * 1.8));
    col = mix(col, vec3(0.08, 0.01, 0.0), smoothstep(0.0, 1.0, h) * 0.6);
    col += vec3(1.5, 0.4, 0.1) * pow(1.0 - h, 6.0) * 0.6;
  } else {
    col = mix(vec3(0.02, 0.03, 0.07), vec3(0.08, 0.1, 0.2), pow(1.0 - h, 3.0));
    vec2 sp = dir.xz / max(dir.y, 0.05) * 30.0;
    float st = step(0.997, hash(floor(sp))) * smoothstep(0.0, 0.3, h);
    col += vec3(st) * (0.6 + 0.4 * sin(uTime * 3.0 + hash(floor(sp)) * 20.0));
    vec3 moonDir = normalize(vec3(0.5, 0.55, -0.65));
    float m = dot(dir, moonDir);
    col += vec3(1.0, 0.95, 0.8) * smoothstep(0.9993, 0.9996, m) * 2.5 + vec3(0.3, 0.35, 0.5) * pow(max(m, 0.0), 60.0);
    float cl = fbm(cp * 0.8 + vec2(uTime * 0.02, 0.0));
    col = mix(col, vec3(0.12, 0.13, 0.18), smoothstep(0.5, 0.85, cl) * 0.8);
  }
  outColor = vec4(col, 1.0);
}`;

export const weaponVS = `#version 300 es
layout(location=0) in vec2 aCorner; // 0..1
uniform vec4 uRect; // x0 y0 x1 y1 in NDC
out vec2 vUV;
void main() {
  vUV = vec2(aCorner.x, 1.0 - aCorner.y);
  gl_Position = vec4(mix(uRect.x, uRect.z, aCorner.x), mix(uRect.y, uRect.w, aCorner.y), 0.0, 1.0);
}`;

export const weaponFS = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray uTex, uTexE;
uniform float uLayer;
uniform vec3 uLight;
uniform vec3 uTint;
uniform float uFlash;
in vec2 vUV; out vec4 outColor;
void main() {
  vec4 t = texture(uTex, vec3(vUV, uLayer));
  if (t.a < 0.02) discard;
  vec3 alb = t.rgb / max(t.a, 1e-3);
  // light falls off toward the bottom of the screen (hands in shadow)
  vec3 l = uLight * (0.75 + 0.35 * vUV.y * 0.0 + 0.25 * (1.0 - vUV.y));
  vec3 col = alb * uTint * (l + uFlash * vec3(1.0, 0.7, 0.4) * (1.0 - vUV.y) * 1.5);
  col += texture(uTexE, vec3(vUV, uLayer)).rgb * 1.6;
  outColor = vec4(col * t.a, t.a);
}`;

export const brightFS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform float uThreshold;
in vec2 vUV; out vec4 outColor;
void main() {
  vec2 px = 1.0 / vec2(textureSize(uSrc, 0));
  vec3 c = (texture(uSrc, vUV + px * vec2(-0.5, -0.5)).rgb + texture(uSrc, vUV + px * vec2(0.5, -0.5)).rgb +
            texture(uSrc, vUV + px * vec2(-0.5, 0.5)).rgb + texture(uSrc, vUV + px * vec2(0.5, 0.5)).rgb) * 0.25;
  float br = max(c.r, max(c.g, c.b));
  float k = 0.5;
  float soft = clamp(br - uThreshold + k, 0.0, 2.0 * k);
  soft = soft * soft / (4.0 * k + 1e-4);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
  outColor = vec4(min(c * contrib, vec3(30.0)), 1.0);
}`;

export const downFS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
in vec2 vUV; out vec4 outColor;
void main() {
  vec2 px = 1.0 / vec2(textureSize(uSrc, 0));
  vec3 c = texture(uSrc, vUV).rgb * 4.0;
  c += texture(uSrc, vUV + px * vec2(-1.0, -1.0)).rgb;
  c += texture(uSrc, vUV + px * vec2(1.0, -1.0)).rgb;
  c += texture(uSrc, vUV + px * vec2(-1.0, 1.0)).rgb;
  c += texture(uSrc, vUV + px * vec2(1.0, 1.0)).rgb;
  outColor = vec4(c / 8.0, 1.0);
}`;

export const upFS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
in vec2 vUV; out vec4 outColor;
void main() {
  vec2 px = 1.0 / vec2(textureSize(uSrc, 0));
  vec3 c = vec3(0.0);
  c += texture(uSrc, vUV + px * vec2(-2.0, 0.0)).rgb;
  c += texture(uSrc, vUV + px * vec2(2.0, 0.0)).rgb;
  c += texture(uSrc, vUV + px * vec2(0.0, -2.0)).rgb;
  c += texture(uSrc, vUV + px * vec2(0.0, 2.0)).rgb;
  c += texture(uSrc, vUV + px * vec2(-1.0, -1.0)).rgb * 2.0;
  c += texture(uSrc, vUV + px * vec2(1.0, -1.0)).rgb * 2.0;
  c += texture(uSrc, vUV + px * vec2(-1.0, 1.0)).rgb * 2.0;
  c += texture(uSrc, vUV + px * vec2(1.0, 1.0)).rgb * 2.0;
  outColor = vec4(c / 12.0, 1.0);
}`;

export const compositeFS = `#version 300 es
precision highp float;
uniform sampler2D uScene, uBloom;
uniform float uBloomStrength, uExposure, uTime, uGrain, uVignette, uAberration, uSaturation;
uniform vec4 uFlash;      // rgb, amount (damage / pickup flashes)
uniform vec3 uGrade;      // per-theme color grade multiplier
uniform vec2 uRes;
in vec2 vUV; out vec4 outColor;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime * 7.13) * 43758.5453); }
void main() {
  vec2 uv = vUV;
  vec2 cd = uv - 0.5;
  vec3 c;
  if (uAberration > 0.0) {
    vec2 off = cd * uAberration * 0.012;
    c = vec3(texture(uScene, uv + off).r, texture(uScene, uv).g, texture(uScene, uv - off).b);
  } else c = texture(uScene, uv).rgb;
  c += texture(uBloom, uv).rgb * uBloomStrength;
  c *= uExposure * uGrade;
  c = aces(c);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSaturation);
  c = mix(c, uFlash.rgb, uFlash.a * (0.35 + 0.65 * smoothstep(0.1, 0.75, length(cd))));
  float v = smoothstep(0.85, 0.2, length(cd * vec2(uRes.x / uRes.y, 1.0) * 0.9));
  c *= mix(1.0, v, uVignette);
  c = pow(c, vec3(1.0 / 2.2));
  c += (hash(uv * uRes) - 0.5) * uGrain;
  outColor = vec4(c, 1.0);
}`;
