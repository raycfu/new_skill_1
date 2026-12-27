// The Ultron face, from a single HD still image (assets/ultron-face.png).
// The image is the art; this file brings it to life with WebGL2 shaders:
//   - the black background is keyed to alpha, so the head floats on the desktop
//   - a glow mask is derived from the image itself (bright red/orange = light leaking
//     from the seams, bright pixels in the eye region = eyes), and drives breathing seam
//     glow, a multi-radius bloom, eye pulses and blinks, the mouth glow while speaking,
//     a scan line while thinking, and a hot, flickering, trembling look when angry
//   - a true perspective tilt toward the cursor, with a tiny depth-from-luminance parallax
//   - an occasional soft specular streak across the chrome
//   - faint background layers: a red radial glow, a refined HUD ring, a few embers,
//     and ripple rings while listening
//   - Jarvis theme: the saturated reds are hue-rotated to cyan-blue (chrome stays neutral)
//   - filmic finish: a tone-mapped glow add, fine grain, a subtle vignette
//
//   createFace(canvas, { preserve, theme, image?, src?, tunables? }) ->
//     { setState, setMood, setAmplitude, setGaze, setTheme, state, renderOnce, dispose }
//   states: idle | listening | thinking | speaking      moods: calm | angry
//
// Same API as face_sdf.mjs. Works with any image: any size, square or not.
// Raw WebGL2, no libraries, works offline. Everything image-space (masks, bloom) is
// computed once at load; each frame is one full-screen pass.

// ---------------------------------------------------------------------------
// TUNABLES: tweak these after the real image arrives.
// Image coordinates are fractions of the image: x 0 = left, y 0 = top.
// ---------------------------------------------------------------------------
export const TUNABLES = {
  fitMode: 'head',        // 'head': fit the detected head to headFit of the canvas height; 'image': fit the whole image
  headFit: 0.80,          // head height as a fraction of the canvas height (fitMode 'head')
  imageFit: 0.98,         // image size as a fraction of the canvas (fitMode 'image', or when no head is found)
  centerY: 0.0,           // move the head up (+) or down (-), in canvas half-heights

  keyLow: 0.10,           // luminance key outside the head: below this (sRGB max channel) = background;
  keyHigh: 0.42,          //   dim pixels in between are treated as light (additive), so baked-in haze never darkens the desktop
  fillHoles: true,        // everything the background can't reach from the image border counts as solid head
  fillThreshold: 0.07,    //   luminance (sRGB) that separates the head from the black background (and baked-in red haze)

  glowThreshold: 0.45,    // seam glow: min red (sRGB 0..1) for a pixel to count as glowing light
  glowSaturation: 0.42,   // seam glow: min saturation (keeps chrome reflections out)
  eyeRect: [0.30, 0.40, 0.70, 0.50], // default eye region [x0, y0, x1, y1] (auto-detected when possible)
  autoDetectEyes: true,
  eyeThreshold: 0.55,     // eye: min brightness inside the eye region

  bloomStrength: 1.0,     // overall bloom
  bloomRadius: 1.0,       // bloom spread
  glowBreath: 0.30,       // how much the seams breathe (0 = steady)
  glowRedness: 0.65,      // push the image's seam light toward deep red (0 = keep the image's own colour, 1 = pure red)
  angryRed: 0.7,          // how much deeper red and brighter the seams go when angry

  parallaxDeg: 8.0,       // max head tilt toward the cursor, in degrees
  depthParallax: 0.006,   // bright plates shift this much more than dark ones (image heights; 0 = off)

  specularEvery: 7.5,     // seconds between specular sweeps (0 = off)
  specularStrength: 0.5,

  hud: true,              // the thin rotating HUD ring
  embers: true,
  backGlow: 1.0,          // the faint radial glow behind the head
  grain: 0.010,
  vignette: 0.10,
};

export const DEFAULT_IMAGE_URL = new URL('../assets/ultron-face.png', import.meta.url).href;

// Loads the face image. Rejects if it's missing or can't be decoded.
export function loadFaceImage(src = DEFAULT_IMAGE_URL) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(() => resolve(img));
    img.onerror = () => reject(new Error('face image not found: ' + src));
    img.src = src;
  });
}

// ---------------------------------------------------------------------------
// Image analysis (plain JS, runs once at load on a small copy of the image).
// Finds the head's bounding box, the two eyes and the glow colour.
// ---------------------------------------------------------------------------
const srgbToLin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / (2 * r + 1);
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// binary dilate (max) or erode (min) with a square of radius r
function morph(src, w, h, r, isMax) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  const pick = isMax ? (a, b) => (a | b) : (a, b) => (a & b);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = src[y * w + x];
    for (let d = 1; d <= r; d++) v = pick(pick(v, src[y * w + Math.max(0, x - d)]), src[y * w + Math.min(w - 1, x + d)]);
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = tmp[y * w + x];
    for (let d = 1; d <= r; d++) v = pick(pick(v, tmp[Math.max(0, y - d) * w + x]), tmp[Math.min(h - 1, y + d) * w + x]);
    out[y * w + x] = v;
  }
  return out;
}

export function analyzeImageData({ data, width: w, height: h }, tun = TUNABLES) {
  const T = { ...TUNABLES, ...tun };
  const N = w * h;
  let transparent = 0;
  for (let i = 0; i < N; i++) if (data[i * 4 + 3] < 250) transparent++;
  const hasAlpha = transparent > N * 0.01;

  const lum = new Float32Array(N), white = new Float32Array(N), red = new Float32Array(N);
  const key = new Uint8Array(N);
  const keyMid = T.fillThreshold;
  let gr = 0, gg = 0, gb = 0, gn = 0;
  for (let i = 0; i < N; i++) {
    const a = data[i * 4 + 3] / 255;
    const m = hasAlpha ? a : 1;
    const r = (data[i * 4] / 255) * m, g = (data[i * 4 + 1] / 255) * m, b = (data[i * 4 + 2] / 255) * m;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx > 1e-4 ? (mx - mn) / mx : 0;
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    key[i] = hasAlpha ? (a > 0.5 ? 1 : 0) : (lum[i] > keyMid ? 1 : 0);
    white[i] = lum[i] * 0.55 + mn * 0.45;
    const isRed = r >= g && r >= b && g < r * 0.7 && b < r * 0.65;
    red[i] = isRed && sat > 0.45 ? r : 0;
    if (isRed && r > 0.5 && sat > 0.5) { gr += srgbToLin(r); gg += srgbToLin(g); gb += srgbToLin(b); gn++; }
  }

  // solid: everything the background can't reach from the image border (closes 1-2 px gaps first)
  const rr = Math.max(1, Math.round(Math.min(w, h) / 256));
  let solid = null;
  if (T.fillHoles) {
    const closed = morph(key, w, h, rr, true);
    const reach = new Uint8Array(N), queue = new Int32Array(N);
    let qh = 0, qt = 0;
    const push = (i) => { if (!reach[i] && !closed[i]) { reach[i] = 1; queue[qt++] = i; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (qh < qt) {
      const i = queue[qh++], x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < N - w) push(i + w);
    }
    const inside = new Uint8Array(N);
    for (let i = 0; i < N; i++) inside[i] = reach[i] ? 0 : 1;
    solid = morph(inside, w, h, rr + 1, false);
    for (let i = 0; i < N; i++) solid[i] *= 255;
  }

  // head bounding box: rows/columns with enough opaque pixels
  const minCount = Math.max(2, Math.round(Math.min(w, h) * 0.006));
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (key[y * w + x]) { rows[y]++; cols[x]++; }
  let y0 = rows.findIndex((c) => c >= minCount), x0 = cols.findIndex((c) => c >= minCount);
  let y1 = h - 1 - [...rows].reverse().findIndex((c) => c >= minCount);
  let x1 = w - 1 - [...cols].reverse().findIndex((c) => c >= minCount);
  const headFound = y0 >= 0 && x0 >= 0 && (y1 - y0) > h * 0.1 && (x1 - x0) > w * 0.1;
  const head = headFound ? [x0 / w, y0 / h, (x1 + 1) / w, (y1 + 1) / h] : [0, 0, 1, 1];

  // eyes: the two brightest (whitish, glowing) blobs in the upper-middle half of the head
  let eyes = null, eyeL = null, eyeR = null, eyesFound = false;
  if (T.autoDetectEyes) {
    const r = Math.max(1, Math.round(Math.min(w, h) / 128));
    const bw = boxBlur(white, w, h, r), br = boxBlur(red, w, h, r * 3);
    const score = new Float32Array(N);
    for (let i = 0; i < N; i++) score[i] = bw[i] + 0.35 * br[i];
    const hx0 = head[0] * w, hx1 = head[2] * w, hy0 = head[1] * h, hh = (head[3] - head[1]) * h;
    const ry0 = Math.floor(hy0 + hh * 0.18), ry1 = Math.ceil(hy0 + hh * 0.66);
    const cx = (hx0 + hx1) / 2;
    const rx0 = Math.floor(hx0 + (hx1 - hx0) * 0.14), rx1 = Math.ceil(hx1 - (hx1 - hx0) * 0.14);
    const best = [{ s: -1, i: -1 }, { s: -1, i: -1 }];
    let sum = 0, cnt = 0;
    for (let y = ry0; y <= ry1; y++) for (let x = rx0; x <= rx1; x++) {
      const i = y * w + x, side = x < cx ? 0 : 1;
      sum += score[i]; cnt++;
      if (score[i] > best[side].s) best[side] = { s: score[i], i };
    }
    const mean = sum / Math.max(1, cnt);
    const blob = (seed, peak) => {
      // flood fill around the peak, staying inside the search region
      const thr = peak * 0.72, seen = new Uint8Array(N), stack = [seed];
      let bx0 = w, by0 = h, bx1 = 0, by1 = 0, n = 0;
      seen[seed] = 1;
      while (stack.length && n < N * 0.05) {
        const i = stack.pop(), x = i % w, y = (i / w) | 0;
        n++; bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < rx0 || nx > rx1 || ny < ry0 || ny > ry1) continue;
          const j = ny * w + nx;
          if (!seen[j] && score[j] >= thr) { seen[j] = 1; stack.push(j); }
        }
      }
      return { x0: bx0 / w, y0: by0 / h, x1: (bx1 + 1) / w, y1: (by1 + 1) / h, n, capped: stack.length > 0 };
    };
    // the eyes must stand out from the rest of the face
    if (Math.min(best[0].s, best[1].s) >= Math.max(0.45, mean * 1.4 + 0.12)) {
      const L = blob(best[0].i, best[0].s), R = blob(best[1].i, best[1].s);
      const lc = [(L.x0 + L.x1) / 2, (L.y0 + L.y1) / 2], rc = [(R.x0 + R.x1) / 2, (R.y0 + R.y1) / 2];
      const hc = cx / w;
      const ok = !L.capped && !R.capped && Math.abs(lc[1] - rc[1]) < 0.05 && Math.abs((hc - lc[0]) - (rc[0] - hc)) < 0.08 &&
        (L.x1 - L.x0) < 0.3 && (R.x1 - R.x0) < 0.3 && (L.y1 - L.y0) < 0.15 && (R.y1 - R.y0) < 0.15 &&
        (L.x1 - L.x0) >= 0.9 * (L.y1 - L.y0) && (R.x1 - R.x0) >= 0.9 * (R.y1 - R.y0) &&   // eyes are not tall slivers (rims, edges)
        Math.abs(best[0].s - best[1].s) < Math.max(best[0].s, best[1].s) * 0.35;
      if (ok) {
        const pad = (b) => { const p = Math.max(0.008, (b.y1 - b.y0) * 0.35); return [b.x0 - p, b.y0 - p, b.x1 + p, b.y1 + p]; };
        const l = pad(L), rr = pad(R);
        eyes = [Math.min(l[0], rr[0]), Math.min(l[1], rr[1]), Math.max(l[2], rr[2]), Math.max(l[3], rr[3])];
        eyeL = [lc[0], lc[1], L.x1 - L.x0, L.y1 - L.y0];
        eyeR = [rc[0], rc[1], R.x1 - R.x0, R.y1 - R.y0];
        eyesFound = true;
      }
    }
  }
  if (!eyes) {
    const e = T.eyeRect, mx = (e[0] + e[2]) / 2, ew = (e[2] - e[0]) / 2, eh = e[3] - e[1], my = (e[1] + e[3]) / 2;
    eyes = [...e];
    eyeL = [mx - ew * 0.5, my, ew * 0.8, eh * 0.6];
    eyeR = [mx + ew * 0.5, my, ew * 0.8, eh * 0.6];
  }

  // glow colour from the image's own seams (linear), normalised so the brightest channel is 1
  let glow = [1.0, 0.07, 0.03];
  if (gn > N * 0.0005) {
    const m = Math.max(gr, gg, gb);
    glow = [gr / m, gg / m, gb / m];
  }
  return { head, headFound, eyes, eyeL, eyeR, eyesFound, hasAlpha, glow, solid, width: w, height: h };
}

// Where the image goes on the canvas: returns the image-uv of the canvas centre and
// image-uv units per canvas unit (canvas units: -1..1 vertically).
export function computeFit(info, imgW, imgH, canvasAspect = 1, tun = TUNABLES) {
  const T = { ...TUNABLES, ...tun };
  const A = imgW / imgH;
  let dv, center;
  if (T.fitMode === 'head' && info.headFound) {
    const hh = info.head[3] - info.head[1];
    const hw = (info.head[2] - info.head[0]) * A;     // in image heights
    const span = Math.max(hh / (2 * T.headFit), hw / (2 * T.headFit * canvasAspect));
    dv = span;
    center = [(info.head[0] + info.head[2]) / 2, (info.head[1] + info.head[3]) / 2];
  } else {
    dv = Math.max(1 / (2 * T.imageFit), A / (2 * T.imageFit * canvasAspect));
    center = [0.5, 0.5];
  }
  center[1] += T.centerY * dv;
  return { center, du: dv / A, dv };
}

// ---------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------
const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUV;
void main(){ vUV = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

// shared: derive the masks from an image texel (I = image uv, y down)
const COMMON = `
uniform float uKeyLo, uKeyHi, uGlowT, uGlowS, uEyeT, uHasAlpha;
uniform vec4 uEyeRect;
float maxc(vec3 c){ return max(c.r, max(c.g, c.b)); }
float minc(vec3 c){ return min(c.r, min(c.g, c.b)); }
vec3 toSrgb(vec3 c){ c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
// x = seam glow, y = eye, z = key (alpha), w = "saturated red" weight (for the Jarvis hue rotation)
vec4 masks(vec4 tex, vec2 I){
  vec3 s = toSrgb(tex.rgb);
  float mx = maxc(s), mn = minc(s);
  float sat = (mx - mn) / max(mx, 1e-4);
  float rr = max(s.r, 1e-4);
  float redHue = step(max(s.g, s.b), s.r + 1e-4) * (1.0 - smoothstep(0.55, 0.85, s.g / rr)) * (1.0 - smoothstep(0.45, 0.80, s.b / rr));
  float seam = smoothstep(uGlowT, uGlowT + 0.25, s.r) * smoothstep(uGlowS, uGlowS + 0.25, sat) * redHue;
  vec2 lo = smoothstep(uEyeRect.xy - 0.012, uEyeRect.xy + 0.004, I);
  vec2 hi = 1.0 - smoothstep(uEyeRect.zw - 0.004, uEyeRect.zw + 0.012, I);
  float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
  float eye = lo.x * lo.y * hi.x * hi.y * smoothstep(uEyeT, uEyeT + 0.25, max(lum, mx * 0.8));
  float key = uHasAlpha > 0.5 ? tex.a : smoothstep(uKeyLo, uKeyHi, mx);
  return vec4(seam, eye, key, smoothstep(0.12, 0.40, sat) * redHue);
}
vec4 sampleImg(sampler2D t, vec2 I){
  vec4 c = texture(t, I);
  c.rgb *= mix(1.0, c.a, uHasAlpha);
  return c;
}`;

// pass 1 (once): the mask texture: seam, eye, key, luminance
const MASK_FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uImg;
${COMMON}
void main(){
  vec2 I = vUV;   // texel row t holds image row t: the mask is addressed with image uv, like the image
  vec4 tex = sampleImg(uImg, I);
  vec4 m = masks(tex, I);
  float lum = dot(toSrgb(tex.rgb), vec3(0.2126, 0.7152, 0.0722));
  outColor = vec4(m.x, m.y, m.z, lum);
}`;

// pass 2 (once): separable gaussian blur of the glow masks, on a padded domain so the
// bloom can spill past the image edges
const BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uSrc;
uniform vec2 uDir;
uniform float uFromMask, uPad, uLod;
vec4 src(vec2 P){
  if (uFromMask > 0.5){
    vec2 I = P * (1.0 + 2.0 * uPad) - uPad;
    if (any(lessThan(I, vec2(0.0))) || any(greaterThan(I, vec2(1.0)))) return vec4(0.0);
    vec4 m = textureLod(uSrc, I, uLod);
    return vec4(m.x, m.y, 0.0, 0.0);
  }
  return texture(uSrc, P);
}
void main(){
  vec4 c = src(vUV) * 0.2270270270;
  c += (src(vUV + uDir * 1.3846153846) + src(vUV - uDir * 1.3846153846)) * 0.3162162162;
  c += (src(vUV + uDir * 3.2307692308) + src(vUV - uDir * 3.2307692308)) * 0.0702702703;
  outColor = c;
}`;

// pass 3 (every frame): the face
const MAIN_FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uImg, uMask, uBl0, uBl1, uBl2, uBl3;
uniform vec2  uRes;
uniform float uTime;
uniform vec2  uCenter, uDUV;      // image uv at the canvas centre; image uv per canvas unit
uniform vec2  uTilt;              // yaw, pitch (radians)
uniform vec2  uOffset;            // tremble + bob, canvas units
uniform float uPad;
uniform vec4  uHead;              // head box, image uv
uniform vec4  uEyeL, uEyeR;       // eye centre xy + size, image uv
uniform vec2  uGaze;
uniform float uBreath, uEyePulse, uBlink, uFlicker;
uniform float uListen, uThink, uSpeak, uAmp, uAngry, uJar, uRedK, uAngryK;
uniform vec3  uGlowCol, uHot;
uniform float uBloom, uDepthK, uDepthLod, uFill, uBreathK;
uniform sampler2D uSolid;
uniform float uSpecEvery, uSpecK;
uniform float uHud, uEmb, uBack, uGrain, uVig;
${COMMON}

#define PI 3.14159265
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

// Jarvis: hue-rotate (YIQ, luma preserving) only red/orange/pink hues to cyan-blue,
// lifting the saturated ones a little; neutral chrome has no chroma, so it stays neutral
vec3 jarvisRot(vec3 c, float amt){
  float Y = dot(c, vec3(0.299, 0.587, 0.114));
  float I = dot(c, vec3(0.596, -0.274, -0.322));
  float Q = dot(c, vec3(0.211, -0.523, 0.312));
  float hue = atan(Q, I);                                  // pure red sits near +0.34 rad
  float w = (1.0 - smoothstep(0.9, 1.5, abs(hue - 0.30))) * amt;
  float a = 2.62 * w;
  float ca = cos(a), sa = sin(a);
  vec2 iq = vec2(ca * I - sa * Q, sa * I + ca * Q);
  float chroma = length(vec2(I, Q)) / max(Y + 0.05, 0.05);
  Y *= 1.0 + 0.45 * w * smoothstep(0.3, 1.2, chroma);
  return max(vec3(Y + 0.956 * iq.x + 0.621 * iq.y, Y - 0.272 * iq.x - 0.647 * iq.y, Y - 1.106 * iq.x + 1.703 * iq.y), 0.0);
}

void main(){
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = (frag - 0.5 * uRes) / uRes.y * 2.0;
  float t = uTime;
  float px = 2.0 / uRes.y;

  // ---------- perspective tilt: intersect the view ray with the rotated image plane ----------
  vec2 q = uv - uOffset;
  const float D = 3.4;
  float cy = cos(uTilt.x), sy = sin(uTilt.x), cp = cos(uTilt.y), sp = sin(uTilt.y);
  vec3 ex = vec3(cy, 0.0, -sy);
  vec3 ey = vec3(sy * sp, cp, cy * sp);
  vec3 n  = vec3(sy * cp, -sp, cy * cp);
  vec3 ro = vec3(0.0, 0.0, D), rd = vec3(q, -D);
  vec3 hit = ro + rd * (-dot(n, ro) / dot(n, rd));
  vec2 pl = vec2(dot(hit, ex), dot(hit, ey));
  vec2 I = uCenter + vec2(pl.x * uDUV.x, -pl.y * uDUV.y);
  // depth from luminance: bright (near) plates slide a little further with the tilt
  float depth = textureLod(uMask, I, uDepthLod).a;
  I -= vec2(uTilt.x, uTilt.y) / max(radians(6.0), 1e-3) * (depth - 0.3) * uDepthK * vec2(uDUV.x / uDUV.y, 1.0);
  vec2 inb = smoothstep(vec2(0.0), vec2(0.002), I) * smoothstep(vec2(0.0), vec2(0.002), 1.0 - I);
  float inImg = inb.x * inb.y;
  vec2 P = (I + uPad) / (1.0 + 2.0 * uPad);

  vec2 hc = vec2((uHead.x + uHead.z) * 0.5, (uHead.y + uHead.w) * 0.5);
  vec2 hs = vec2(uHead.z - uHead.x, uHead.w - uHead.y);
  vec2 hn = (I - uHead.xy) / hs;   // 0..1 across the head box

  // ---------- live glow parameters ----------
  float energy = uFlicker * (1.0 + 0.55 * uAngry) * (1.0 + 0.25 * uListen);
  float breath = 1.0 - uBreathK + 2.0 * uBreathK * uBreath;
  float scanY = -0.08 + fract(t * 0.42) * 1.16;
  float scan = exp(-abs(hn.y - scanY) * 55.0) * uThink;
  float scanWide = exp(-abs(hn.y - scanY) * 9.0) * uThink;
  float mouthW = smoothstep(0.70, 0.80, hn.y) * (1.0 - smoothstep(1.0, 1.06, hn.y)) * (1.0 - smoothstep(0.22, 0.48, abs(hn.x - 0.5)));
  float talk = uSpeak * uAmp;
  float seamGain = breath * energy + scan * 2.2 + mouthW * talk * 2.6;
  float eyeGain = (0.92 + 0.16 * uEyePulse) * (1.0 - 0.88 * uBlink) * (1.0 + 0.5 * uAngry + 0.2 * uListen) * uFlicker;

  // ---------- the head ----------
  vec4 tex = sampleImg(uImg, I) * inImg;
  vec4 m = masks(tex, I);
  float solid = uFill > 0.5 ? smoothstep(0.35, 0.75, texture(uSolid, I).r) : 0.0;
  float a = max(m.z, solid) * inImg;
  vec3 col = tex.rgb;
  // Jarvis: rotate only the saturated reds
  if (uJar > 0.001) col = jarvisRot(col, uJar);
  col *= 1.0 + m.x * (seamGain - 1.0);
  col *= 1.0 + m.y * (eyeGain - 1.0);
  col += uHot * m.x * uAngry * 0.08 * seamGain;
  // push the baked-in orange seam light toward deep red (more when angry), chrome untouched
  float redPush = m.x * (1.0 - uJar) * clamp(uRedK * 0.75 + uAngry * uAngryK * 0.5, 0.0, 1.0);
  col = mix(col, col * vec3(1.15, 0.42, 0.32), redPush);
  // eye glint that follows the cursor
  for (int i = 0; i < 2; i++){
    vec4 e = i == 0 ? uEyeL : uEyeR;
    vec2 gc = e.xy + vec2(uGaze.x * e.z * 0.28, uGaze.y * e.w * 0.22);
    vec2 d = (I - gc) / max(e.zw * vec2(0.28, 0.5), vec2(1e-4));
    col += uHot * exp(-dot(d, d)) * m.y * 0.55 * eyeGain;
  }
  // speaking: the mouth seams run white-hot with the voice, and light up the lower face
  col += mix(uGlowCol, uHot, 0.55) * m.x * mouthW * talk * 0.9;
  col += uGlowCol * mouthW * talk * a * 0.05;
  // thinking: a thin scan line across the plates
  col += mix(uGlowCol, uHot, 0.5) * scan * a * 0.22;

  // specular sweep: a soft white streak gliding across bright, neutral chrome
  if (uSpecEvery > 0.0){
    float ph = fract(t / uSpecEvery);
    float pos = mix(-0.35, 1.45, smoothstep(0.0, 0.30, ph));
    float band = hn.x * 0.75 + hn.y * 0.55 - pos * 1.3 + (depth - 0.3) * 0.08;
    float streak = exp(-band * band / 0.0028) + 0.35 * exp(-band * band / 0.02);
    vec3 s = toSrgb(tex.rgb);
    float lm = dot(s, vec3(0.2126, 0.7152, 0.0722));
    float sat = (maxc(s) - minc(s)) / max(maxc(s), 1e-4);
    float chrome = smoothstep(0.10, 0.65, lm) * (1.0 - smoothstep(0.35, 0.8, sat)) * (0.35 + 0.65 * smoothstep(0.3, 0.8, lm));
    col += vec3(1.0, 0.98, 0.96) * streak * chrome * a * uSpecK * smoothstep(0.0, 0.03, ph) * (1.0 - smoothstep(0.27, 0.30, ph));
  }

  // ---------- bloom (precomputed image-space blur, modulated live) ----------
  vec4 b0 = texture(uBl0, P), b1 = texture(uBl1, P), b2 = texture(uBl2, P), b3 = texture(uBl3, P);
  vec2 bl = b0.xy * 0.55 + b1.xy * 0.45 + b2.xy * 0.40 + b3.xy * 0.30;
  float seamB = bl.x * (breath * energy + scanWide * 1.8 + mouthW * talk * 5.0);
  vec3 glowCol = mix(uGlowCol, vec3(1.0, 0.02, 0.01), uAngry * uAngryK * 0.6 * (1.0 - uJar));
  vec3 glow = glowCol * seamB * 0.85 + mix(glowCol, uHot, 0.3) * bl.y * eyeGain * 1.5;
  glow += mix(glowCol, uHot, 0.3) * b0.x * uAngry * 0.15;
  glow *= uBloom * (1.0 + 0.6 * uAngry * uAngryK);

  // ---------- background (behind the head) ----------
  vec3 bg = vec3(0.0);
  float r = length(uv);
  float ang = atan(uv.y, uv.x);
  float back = exp(-pow(length(uv * vec2(1.25, 0.95)) / 0.62, 2.0));
  bg += glowCol * back * (0.045 + 0.015 * uBreath + 0.03 * talk + 0.03 * uAngry) * uBack;
  float halo = 0.0;
  if (uHud > 0.5){
    float ringR = 0.925;
    float rotA = t * 0.05;
    float segF = (ang + rotA) / (2.0 * PI) * 7.0;
    float arcs = step(0.12, fract(segF)) * step(fract(segF), 0.58) * (0.3 + 0.7 * hash12(vec2(floor(segF), 3.0)));
    float thin = smoothstep(px * 0.9, 0.0, abs(r - ringR)) * 0.55;
    float thick = smoothstep(px * 1.1, 0.0, abs(r - ringR - 0.028) - 0.0012) * arcs;
    float tickA = fract((ang - rotA * 0.6) / (2.0 * PI) * 144.0);
    float ticks = smoothstep(px, 0.0, abs(tickA - 0.5) / 144.0 * 2.0 * PI * r - 0.0005) * step(abs(r - ringR + 0.03), 0.007);
    float major = step(0.66, fract((ang - rotA * 0.6) / (2.0 * PI) * 12.0 + 0.04));
    ticks *= mix(0.25, 1.0, major);
    float inner = smoothstep(px, 0.0, abs(r - ringR + 0.06)) * 0.25 * (0.5 + 0.5 * sin(ang * 3.0 - t * 0.3));
    halo += (thin * 0.10 + thick * 0.15 + ticks * 0.18 + inner * 0.12) * (0.85 + 0.15 * uBreath + 0.35 * uAngry);
    float sweepA = mod(ang + t * 2.4, 2.0 * PI);
    halo += smoothstep(px * 2.0, 0.0, abs(r - ringR) - 0.002) * exp(-sweepA * 2.2) * uThink * 1.6;
  }
  for (int i = 0; i < 3; i++){
    float ph = fract(t * 0.55 + float(i) / 3.0);
    float rr = 0.50 + ph * 0.55;
    halo += smoothstep(px * 2.5, 0.0, abs(r - rr)) * (1.0 - ph) * smoothstep(0.0, 0.15, ph) * uListen * 0.55;
    halo += exp(-abs(r - rr) * 40.0) * (1.0 - ph) * uListen * 0.05;
  }
  bg += glowCol * halo;
  if (uEmb > 0.5){
    for (int i = 0; i < 2; i++){
      float sc = 6.0 + float(i) * 7.0;
      vec2 g = uv * sc - vec2(0.0, t * (0.18 + 0.12 * float(i))) + float(i) * 13.1;
      vec2 id = floor(g);
      float h = hash12(id + float(i) * 7.7);
      if (h > 0.86){
        vec2 o = vec2(hash12(id + 3.1), hash12(id + 9.4)) * 0.6 + 0.2;
        o += 0.10 * vec2(sin(t * 0.7 + h * 30.0), cos(t * 0.5 + h * 20.0));
        float dd = length(fract(g) - o);
        float tw = 0.5 + 0.5 * sin(t * 1.7 + h * 50.0);
        float fade = smoothstep(1.05, 0.5, length(uv * vec2(1.15, 0.9)));
        float spot = smoothstep(0.018 + 0.10 * (h - 0.86), 0.0, dd);
        bg += mix(glowCol, uHot, 0.25 + 0.5 * fract(h * 7.0)) * spot * tw * fade * 0.55 * (0.8 + 0.5 * talk + 0.3 * uThink);
      }
    }
  }
  bg *= smoothstep(1.0, 0.88, max(abs(uv.x) / (uRes.x / uRes.y), abs(uv.y)));

  // ---------- composite: base + tone-mapped glow (screen blend, never clips) ----------
  vec3 base = col + bg * (1.0 - a);
  vec3 gx = glow + vec3(max(maxc(glow) - 0.9, 0.0)) * 0.30;   // hot glow bleeds toward white
  vec3 gt = 1.0 - exp(-gx * 1.1);
  vec3 lin = 1.0 - (1.0 - clamp(base, 0.0, 1.0)) * (1.0 - gt);
  lin *= mix(1.0, 1.0 - uVig, smoothstep(0.45, 1.45, r));

  vec3 c = toSrgb(lin);
  float alpha = max(a, clamp(maxc(c) * 1.05, 0.0, 1.0));
  float nz = hash12(frag + fract(t * 7.13) * 117.0) - 0.5;
  c += nz * (uGrain * a + 0.8 / 255.0) * alpha;
  outColor = vec4(clamp(c, 0.0, alpha), alpha);
}`;

const THEMES = {
  ultron: { hot: [1.0, 0.55, 0.38], jar: 0 },
  jarvis: { col: [0.06, 0.42, 1.0], hot: [0.72, 0.9, 1.0], jar: 1 },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;

export function createFace(canvas, opts = {}) {
  const T = { ...TUNABLES, ...(globalThis.ULTRON_FACE_TUNABLES || {}), ...(opts.tunables || {}) };
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: !!opts.preserve, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is not available');

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const program = (fragSrc) => {
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragSrc));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const U = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; U[name] = gl.getUniformLocation(p, name); }
    return { p, U };
  };
  const maskProg = program(MASK_FRAG), blurProg = program(BLUR_FRAG), mainProg = program(MAIN_FRAG);

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const floatRT = !!gl.getExtension('EXT_color_buffer_float');
  const textures = [], fbos = [];
  const makeTex = (w, h, internal, format, type, mip) => {
    const tx = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tx);
    const levels = mip ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    textures.push(tx);
    return tx;
  };
  const makeTarget = (w, h, mip = false) => {
    const internal = floatRT ? gl.RGBA16F : gl.RGBA8;
    const tex = makeTex(w, h, internal, gl.RGBA, floatRT ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, mip);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    fbos.push(fb);
    return { tex, fb, w, h };
  };
  const draw = (target) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : canvas.width, target ? target.h : canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  // ---------- image setup (once) ----------
  let ready = false, info = null, imgW = 1, imgH = 1;
  let imgTex = null, mask = null, blooms = [], solidTexRef = null;
  const PAD = 0.22;

  let currentImg = null;
  function setImage(img) {
    // (re)build everything image-space; frees the previous build first
    textures.splice(0).forEach((tx) => gl.deleteTexture(tx));
    fbos.splice(0).forEach((fb) => gl.deleteFramebuffer(fb));
    ready = false;
    currentImg = img;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    let src = img;
    imgW = img.naturalWidth || img.width; imgH = img.naturalHeight || img.height;
    if (Math.max(imgW, imgH) > maxTex) {
      const s = maxTex / Math.max(imgW, imgH);
      const c = document.createElement('canvas');
      c.width = Math.round(imgW * s); c.height = Math.round(imgH * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      src = c; imgW = c.width; imgH = c.height;
    }
    // analysis on a small copy (falls back to the defaults if the pixels can't be read)
    try {
      const s = 512 / Math.max(imgW, imgH);
      const c = document.createElement('canvas');
      c.width = Math.max(8, Math.round(imgW * s)); c.height = Math.max(8, Math.round(imgH * s));
      const g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, c.width, c.height);
      info = analyzeImageData(g.getImageData(0, 0, c.width, c.height), T);
    } catch (e) {
      info = analyzeImageData({ data: new Uint8ClampedArray(4 * 64), width: 8, height: 8 }, T);
    }

    // the image: sRGB (so the maths is linear), mipmapped, anisotropic
    imgTex = makeTex(imgW, imgH, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));

    const setCommon = (U) => {
      gl.uniform1f(U.uKeyLo, T.keyLow); gl.uniform1f(U.uKeyHi, T.keyHigh);
      gl.uniform1f(U.uGlowT, T.glowThreshold); gl.uniform1f(U.uGlowS, T.glowSaturation);
      gl.uniform1f(U.uEyeT, T.eyeThreshold); gl.uniform1f(U.uHasAlpha, info.hasAlpha ? 1 : 0);
      gl.uniform4fv(U.uEyeRect, info.eyes);
    };

    // the solid-head mask from the analysis
    const solidTex = makeTex(info.width, info.height, gl.R8, gl.RED, gl.UNSIGNED_BYTE, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, info.width, info.height, gl.RED, gl.UNSIGNED_BYTE, info.solid || new Uint8Array(info.width * info.height));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    solidTexRef = solidTex;

    // mask texture, up to 1024 on the long side, mipmapped (for the depth lookups)
    const ms = Math.min(1, 1024 / Math.max(imgW, imgH));
    const mw = Math.max(16, Math.round(imgW * ms)), mh = Math.max(16, Math.round(imgH * ms));
    const maskTex = makeTex(mw, mh, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, true);
    const mfb = gl.createFramebuffer(); fbos.push(mfb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, mfb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, maskTex, 0);
    mask = { tex: maskTex, fb: mfb, w: mw, h: mh };
    gl.useProgram(maskProg.p);
    setCommon(maskProg.U);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.uniform1i(maskProg.U.uImg, 0);
    draw(mask);
    gl.bindTexture(gl.TEXTURE_2D, maskTex);
    gl.generateMipmap(gl.TEXTURE_2D);

    // bloom chain on the padded domain: 512 -> 256 -> 128 -> 64
    const A = imgW / imgH;
    let bw = Math.round(512 * Math.min(1, A)), bh = Math.round(512 * Math.min(1, 1 / A));
    gl.useProgram(blurProg.p);
    gl.uniform1i(blurProg.U.uSrc, 0);
    gl.uniform1f(blurProg.U.uPad, PAD);
    let srcTex = maskTex, fromMask = true;
    blooms = [];
    for (let lvl = 0; lvl < 4; lvl++) {
      const tmp = makeTarget(bw, bh), out = makeTarget(bw, bh);
      const rad = T.bloomRadius * (lvl === 0 ? 0.8 : 1.0);
      gl.uniform1f(blurProg.U.uLod, fromMask ? Math.max(0, Math.log2(mw / (bw / (1 + 2 * PAD)))) : 0);
      // horizontal
      gl.uniform1f(blurProg.U.uFromMask, fromMask ? 1 : 0);
      gl.uniform2f(blurProg.U.uDir, rad / bw, 0);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex);
      draw(tmp);
      // vertical
      gl.uniform1f(blurProg.U.uFromMask, 0);
      gl.uniform2f(blurProg.U.uDir, 0, rad / bh);
      gl.bindTexture(gl.TEXTURE_2D, tmp.tex);
      draw(out);
      blooms.push(out.tex);
      srcTex = out.tex; fromMask = false;
      bw = Math.max(8, bw >> 1); bh = Math.max(8, bh >> 1);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // main program constants
    gl.useProgram(mainProg.p);
    const U = mainProg.U;
    setCommon(U);
    ['uImg', 'uMask', 'uBl0', 'uBl1', 'uBl2', 'uBl3', 'uSolid'].forEach((name, i) => gl.uniform1i(U[name], i));
    gl.uniform1f(U.uPad, PAD);
    gl.uniform4fv(U.uHead, info.head);
    gl.uniform4fv(U.uEyeL, info.eyeL);
    gl.uniform4fv(U.uEyeR, info.eyeR);
    gl.uniform1f(U.uBloom, T.bloomStrength);
    gl.uniform1f(U.uDepthK, T.depthParallax);
    gl.uniform1f(U.uDepthLod, Math.log2(mw / 48));
    gl.uniform1f(U.uFill, info.solid && !info.hasAlpha ? 1 : 0);
    gl.uniform1f(U.uBreathK, T.glowBreath);
    gl.uniform1f(U.uSpecEvery, T.specularEvery);
    gl.uniform1f(U.uSpecK, T.specularStrength);
    gl.uniform1f(U.uHud, T.hud ? 1 : 0);
    gl.uniform1f(U.uEmb, T.embers ? 1 : 0);
    gl.uniform1f(U.uBack, T.backGlow);
    gl.uniform1f(U.uGrain, T.grain);
    gl.uniform1f(U.uVig, T.vignette);
    const deep = [1.0, 0.04, 0.02], rk = Math.max(0, Math.min(1, T.glowRedness));
    const g = info.glow.map((v, i) => v + (deep[i] - v) * rk);
    themes.ultron.col = g;
    if (themeName === 'ultron') themeCur.col = [...g];
    ready = true;
  }

  const themes = { ultron: { col: [1.0, 0.07, 0.03], ...THEMES.ultron }, jarvis: { ...THEMES.jarvis } };
  let themeName = themes[opts.theme] ? opts.theme : 'ultron';
  const themeCur = { col: [...themes[themeName].col], hot: [...themes[themeName].hot], jar: themes[themeName].jar };

  let loadErr = null;
  if (opts.image) setImage(opts.image);
  else loadFaceImage(opts.src || DEFAULT_IMAGE_URL).then((img) => { if (!stopped) setImage(img); }).catch((e) => { loadErr = e; console.warn(String(e.message || e)); });

  // render scale: retina by default, drops automatically if frames get slow
  const maxScale = Math.min(window.devicePixelRatio || 1, opts.maxScale || 2);
  let scale = opts.scale || maxScale;
  const resize = () => {
    const w = Math.max(1, Math.round(canvas.clientWidth * scale));
    const h = Math.max(1, Math.round(canvas.clientHeight * scale));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  const target = { state: 'idle', angry: 0, amp: 0, gx: 0, gy: 0 };
  const cur = { listen: 0, think: 0, speak: 0, angry: 0, amp: 0, gx: 0, gy: 0, hx: 0, hy: 0 };
  let blinkAt = performance.now() + 2500, blinkT = -1;
  let last = performance.now(), raf = 0;
  const start = performance.now();
  let slow = 0, fast = 0;
  let breathPh = 0, eyePh = 0;
  const DEG = Math.PI / 180;

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    const frameMs = now - last;
    last = now;
    if (!opts.preserve && !opts.scale) {
      if (frameMs > 22) slow++; else slow = Math.max(0, slow - 1);
      if (frameMs < 15) fast++; else fast = 0;
      if (slow > 30 && scale > 1) { scale = Math.max(1, scale - 0.25); slow = 0; resize(); }
      if (fast > 600 && scale < maxScale) { scale = Math.min(maxScale, scale + 0.25); fast = 0; resize(); }
    }
    const t = (now - start) / 1000;
    const k = 1 - Math.exp(-dt * 7);
    const kf = 1 - Math.exp(-dt * 16);
    const kh = 1 - Math.exp(-dt * 3.2);    // the head turns slower than the eyes: weighty, never rubbery
    cur.listen = lerp(cur.listen, target.state === 'listening' ? 1 : 0, k);
    cur.think = lerp(cur.think, target.state === 'thinking' ? 1 : 0, k);
    cur.speak = lerp(cur.speak, target.state === 'speaking' ? 1 : 0, k);
    cur.angry = lerp(cur.angry, target.angry, k);
    cur.amp = lerp(cur.amp, target.amp, kf);
    cur.gx = lerp(cur.gx, target.gx, kf);
    cur.gy = lerp(cur.gy, target.gy, kf);
    cur.hx = lerp(cur.hx, target.gx, kh);
    cur.hy = lerp(cur.hy, target.gy, kh);
    breathPh += dt * (1.25 + 2.4 * cur.angry);
    eyePh += dt * (0.9 + 1.6 * cur.angry);

    let blink = 0;
    if (!opts.preserve) {
      if (blinkT < 0 && now > blinkAt && target.state !== 'speaking') blinkT = 0;
      if (blinkT >= 0) {
        blinkT += dt;
        blink = Math.sin(clamp(blinkT / 0.15, 0, 1) * Math.PI);
        if (blinkT > 0.15) { blinkT = -1; blinkAt = now + 2800 + Math.random() * 4200; }
      }
    }
    const n1 = Math.sin(t * 37.0) * Math.sin(t * 23.3 + 1.7);
    const flicker = 1 + 0.02 * n1 + cur.angry * (0.14 * n1 + (Math.random() < 0.05 ? -0.3 : 0));
    const tremble = cur.angry * 0.0035;
    const maxT = T.parallaxDeg * DEG;
    const yaw = cur.hx * maxT + Math.sin(t * 0.45) * 0.35 * DEG;
    const pitch = -cur.hy * maxT * 0.75 + Math.sin(t * 0.8) * 0.2 * DEG;
    const bob = Math.sin(t * 1.3) * 0.006;

    const th = themes[themeName];
    for (const key of ['col', 'hot']) for (let i = 0; i < 3; i++) themeCur[key][i] = lerp(themeCur[key][i], th[key][i], k);
    themeCur.jar = lerp(themeCur.jar, th.jar, k);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!ready) return;

    const fit = computeFit(info, imgW, imgH, canvas.width / canvas.height, T);
    const U = mainProg.U;
    gl.useProgram(mainProg.p);
    gl.bindVertexArray(vao);
    const texs = [imgTex, mask.tex, ...blooms, solidTexRef];
    texs.forEach((tx, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tx); });
    gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform1f(U.uTime, t);
    gl.uniform2f(U.uCenter, fit.center[0], fit.center[1]);
    gl.uniform2f(U.uDUV, fit.du, fit.dv);
    gl.uniform2f(U.uTilt, yaw, pitch);
    gl.uniform2f(U.uOffset, (Math.random() - 0.5) * tremble, bob + (Math.random() - 0.5) * tremble);
    gl.uniform2f(U.uGaze, cur.gx, cur.gy);
    gl.uniform1f(U.uBreath, 0.5 + 0.5 * Math.sin(breathPh));
    gl.uniform1f(U.uEyePulse, 0.5 + 0.5 * Math.sin(eyePh));
    gl.uniform1f(U.uBlink, blink);
    gl.uniform1f(U.uFlicker, flicker);
    gl.uniform1f(U.uListen, cur.listen);
    gl.uniform1f(U.uThink, cur.think);
    gl.uniform1f(U.uSpeak, cur.speak);
    gl.uniform1f(U.uAmp, cur.amp);
    gl.uniform1f(U.uAngry, cur.angry);
    if (U.uRedK) gl.uniform1f(U.uRedK, T.glowRedness);
    if (U.uAngryK) gl.uniform1f(U.uAngryK, T.angryRed);
    gl.uniform1f(U.uJar, themeCur.jar);
    gl.uniform3fv(U.uGlowCol, themeCur.col);
    gl.uniform3fv(U.uHot, themeCur.hot);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  let stopped = false;
  const loop = (now) => { if (stopped) return; frame(now); raf = requestAnimationFrame(loop); };
  raf = requestAnimationFrame(loop);

  return {
    setState(s) { target.state = s; },
    setMood(m) { target.angry = m === 'angry' ? 1 : 0; },
    setAmplitude(a) { target.amp = clamp(a, 0, 1); },
    setGaze(nx, ny) { target.gx = clamp(nx, -1, 1); target.gy = clamp(ny, -1, 1); },
    setTheme(name) { if (themes[name]) themeName = name; },
    get state() { return { ...target }; },
    renderOnce() { frame(performance.now()); },
    get scale() { return scale; },
    get ready() { return ready; },
    get error() { return loadErr; },
    get analysis() { return info ? { ...info, solid: undefined } : null; },
    get tunables() { return { ...T }; },
    // live tuning, e.g. from DevTools: __ultronFace.tune({ glowThreshold: 0.5, bloomStrength: 1.3 })
    tune(partial = {}) { Object.assign(T, partial); if (currentImg) setImage(currentImg); return { ...T }; },
    // measures GPU time per frame (forces the GPU to finish each frame)
    benchmark(frames = 120) {
      const px = new Uint8Array(4);
      frame(performance.now()); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) { frame(performance.now()); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      return (performance.now() - t0) / frames;
    },
    dispose() {
      stopped = true; cancelAnimationFrame(raf); ro.disconnect();
      textures.forEach((tx) => gl.deleteTexture(tx)); fbos.forEach((fb) => gl.deleteFramebuffer(fb));
      [maskProg, blurProg, mainProg].forEach(({ p }) => gl.deleteProgram(p));
      gl.deleteBuffer(buf); gl.deleteVertexArray(vao);
    },
  };
}
