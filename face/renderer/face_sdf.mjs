// The Ultron face, raymarched: an ORIGINAL design (not Marvel's Ultron).
// One full-screen fragment shader sculpts a polished silver-chrome android
// skull out of signed distance fields: a diamond-shaped face with a centre keel,
// V-wedge brows, slit eyes, a hinged segmented jaw, layered feather plates on
// the cheeks, a tall centre crest with a light line, and two sweeping blades
// framing each side. Red-orange light glows from inside every gap.
//
//   createFace(canvas, { preserve, theme }) ->
//     { setState, setMood, setAmplitude, setGaze, setTheme, state, renderOnce, dispose }
//   states: idle | listening | thinking | speaking      moods: calm | angry
//
// Same API as face3d.mjs, so app.mjs can switch with one import line.
// No textures, no models, no three.js: raw WebGL2, works offline.

const VERT = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

uniform vec2  uRes;
uniform float uTime;
uniform float uListen, uThink, uSpeak, uAmp, uAngry, uBlink, uFlicker, uHalo;
uniform vec2  uGaze;      // eye hot-spot target (-1..1)
uniform vec3  uHeadRot;   // yaw, pitch, roll
uniform vec3  uHeadPos;
uniform vec3  uCol;       // main glow colour (linear)
uniform vec3  uHot;       // white-hot colour (linear)
uniform vec3  uEnvTint;   // rim / horizon tint

#define PI 3.14159265

// ---------- helpers ----------
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float smax(float a, float b, float k){ return -smin(-a, -b, k); }
float sdBox(vec3 p, vec3 b){ vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
float sdEll(vec3 p, vec3 r){ float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / k1; }
vec2 rot2(vec2 p, float a){ float c = cos(a), s = sin(a); return vec2(c * p.x + s * p.y, -s * p.x + c * p.y); } // rotate by -a (into local frame)
float seg2(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }

// ---------- animated shape parameters (set once per pixel) ----------
float gBrowA, gBrowY, gEyeA, gEyeY, gJaw, gOpen;
const float MOUTH_Y = -0.665;
const vec3 EYE_C = vec3(0.255, 0.045, 0.0);

// lower jaw swings open on a hinge behind the cheeks
vec3 jawSpace(vec3 q){
  vec2 piv = vec2(-0.42, -0.12);
  vec2 rel = q.yz - piv;
  q.yz = piv + rot2(rel, -gJaw * 1.5);
  return q;
}

// sub-samples reuse the centre sample's AO and shadow
bool gCheap = false; float gAOc = 1.0, gShc = 1.0;

// glow terms written by map()
float gEyeD, gGrooveD;
float gBladeU;
const float FOCAL = 3.0;

// the angular slit of the eye, in eye-local coords (x outward); open scales the height
float eyePoly(vec2 p, float open){
  p.y /= max(open, 0.05) * 1.3;
  p.x /= 1.3;
  vec2 P[5] = vec2[5](vec2(-0.125, 0.030), vec2(0.200, 0.017), vec2(0.085, -0.024), vec2(-0.115, -0.024), vec2(-0.180, 0.002));
  float d = -1e3;
  for (int i = 0; i < 5; i++){
    vec2 a = P[i], b = P[(i + 1) % 5];
    vec2 n = normalize(vec2(a.y - b.y, b.x - a.x));   // outward for clockwise order
    d = max(d, dot(p - a, n));
  }
  return d * min(open, 1.0) * 1.3;
}

// brow wedge: thick at the nose bridge, a sharp blade at the temple (b in brow-local space)
float browD(vec3 b){
  float taper = 1.0 - 0.6 * clamp(b.x / 0.20 * 0.5 + 0.5, 0.0, 1.0);
  b.y -= 0.012 * (1.0 - taper);
  return (sdBox(vec3(b.x, b.y / taper, b.z), vec3(0.20, 0.03, 0.05)) - 0.01) * taper;
}

// a sweeping parenthesis blade framing the head (q has x mirrored); u = 0 inner edge .. 1 outer edge
float sweepBlade(vec3 q, float rx, float ry, float cy, float th, float zc, float aTop, float aBot, out float u){
  vec2 p = (q.xy - vec2(0.0, cy)) / vec2(rx, ry);
  float e = (length(p) - 1.0) * min(rx, ry) * 0.95;
  float a = atan(p.y, p.x);
  float thick = th * smoothstep(aBot, aBot + 0.55, a) * smoothstep(aTop, aTop - 0.6, a) * (1.0 + 0.6 * smoothstep(0.2, -0.6, a));
  float band = abs(e) - thick;
  float z0 = zc - 0.30 * p.y * p.y;                // tips sweep back
  float d = max(band, abs(q.z - z0) - 0.06);
  d = max(d, max(a - aTop, aBot - a) * 0.5);
  u = clamp(e / max(thick, 1e-4) * 0.5 + 0.5, 0.0, 1.0);
  return d;
}
float blades(vec3 q, out float u){
  float u1, u2;
  float b1 = sweepBlade(q, 0.84, 1.30, 0.02, 0.028, -0.06, 1.36, -1.02, u1);
  float b2 = sweepBlade(q, 0.72, 1.14, 0.02, 0.019, 0.05, 1.22, -0.90, u2);
  u = b1 < b2 ? u1 : u2;
  return min(b1, b2);
}

// solid head without grooves (q has x mirrored)
float headSolid(vec3 q){
  // swept cranium
  float d = sdEll(q - vec3(0.0, 0.26, -0.15), vec3(0.505, 0.60, 0.68));
  // the mask: a faceted polytope with a centre keel and a narrow V chin
  float m = dot(q, normalize(vec3(0.42, -0.30, 1.0))) - 0.60 + 0.16 * (q.y + 0.25) * (q.y + 0.25) + 0.10 * q.x * q.x; // keel, gently curved so chrome reflections roll
  m = smax(m, (0.30 * q.x + 1.1 * (q.y - 0.30) + q.z - 0.435) / 1.516, 0.06); // forehead slopes back
  m = smax(m, (q.x - 0.60 - 0.50 * min(q.y + 0.18, 0.0) + 0.28 * max(q.y + 0.18, 0.0)) * 0.894, 0.035); // diamond: wide cheekbones, narrow temples and chin
  m = smax(m, dot(q, normalize(vec3(1.0, 0.0, 0.85))) - 0.665, 0.03);        // cheek facet
  m = smax(m, dot(q - vec3(0.0, -1.0, 0.0), normalize(vec3(0.0, -1.0, 0.35))), 0.03); // chin underside
  m = smax(m, dot(q - vec3(0.0, -0.95, 0.0), normalize(vec3(0.85, -0.75, 0.0))) - 0.05, 0.03); // jaw chamfer
  m = smax(m, -q.z - 0.28, 0.05);
  m = smax(m, q.y - 0.55, 0.05);
  d = smin(d, m, 0.09);

  // temple hollows (gives the skull its waist)
  d = smax(d, -sdEll(q - vec3(0.56, 0.12, 0.20), vec3(0.09, 0.17, 0.17)), 0.07);

  // facet the cranium so it reads as machined, not an egg
  vec3 cq = q - vec3(0.0, 0.26, -0.15);
  d = smax(d, dot(cq, normalize(vec3(1.0, 0.85, 0.0))) - 0.53, 0.05);
  d = smax(d, dot(cq, normalize(vec3(0.0, 1.0, -0.7))) - 0.60, 0.05);
  d = smax(d, dot(cq, normalize(vec3(1.0, 0.2, -0.8))) - 0.60, 0.05);
  // a low centre ridge up the forehead, fading into the crown
  // one slim, tall crest blade from the crown to the brow (its light channel is cut by grooves())
  float fin = max(abs(q.x) - 0.024, sdEll(q - vec3(0.0, 0.20, -0.22), vec3(0.70, 0.95, 0.80)));
  fin = max(fin, 0.18 - q.y);
  fin = max(fin, -q.z - 0.55);
  d = smin(d, fin, 0.03);

  // heavy brow ridge: one continuous V from the nose bridge to the temple
  vec3 b = q - vec3(0.215, gBrowY, 0.505);
  b.xy = rot2(b.xy, gBrowA);
  b.yz = rot2(b.yz, 0.30);
  d = smin(d, browD(b), 0.065);

  // recessed slit eye socket under the brow
  vec3 s = q - vec3(EYE_C.x, gEyeY, 0.0);
  s.xy = rot2(s.xy, gEyeA);
  float sock = max(eyePoly(s.xy, mix(1.0, gOpen, 0.6)) - 0.012, 0.445 - s.z);
  d = smax(d, -sock, 0.02);

  // layered armour plates: a V plate up the forehead, cheek plates, chin plates
  float vplate = max(abs(q.x) - 0.040 - (q.y - 0.27) * 0.185, 0.27 - q.y);
  float cheek = -(dot(q.xy - vec2(0.455, -0.02), normalize(vec2(0.565, -0.17))));
  cheek = max(cheek, q.y - 0.02);
  cheek = max(cheek, -q.y - 0.62);
  float chin = max(q.y + 0.80, q.x - 0.115);
  float plates = 0.011 * smoothstep(0.006, -0.006, vplate) + 0.009 * smoothstep(0.006, -0.006, cheek) + 0.008 * smoothstep(0.006, -0.006, chin);
  float rr = length((q.xy - vec2(0.0, 0.10)) / vec2(0.62, 1.0));
  float cell = clamp(floor((rr - 0.70) / 0.075), 0.0, 3.0) * step(q.y, 0.02) * step(-0.72, q.y);
  plates += 0.006 * (3.0 - cell) * step(0.70, rr) * step(q.y, 0.02) * step(0.2, q.x);
  // overlapping forehead side plates and jaw side plates (sit on top, small shadow gap at the seam)
  float fplate = max(max(0.085 + 0.10 * (q.y - 0.25) - q.x, q.x - 0.21 - 0.16 * (q.y - 0.25)), 0.24 - q.y);
  float jplate = max(max(0.24 - q.x, q.y + 0.56), -0.86 - q.y);
  plates += 0.010 * smoothstep(0.004, -0.004, fplate) + 0.008 * smoothstep(0.004, -0.004, jplate);
  // rivets
  float rv = 1e3;
  rv = min(rv, length(q.xy - vec2(0.17, -0.85)));
  rv = min(rv, length(q.xy - vec2(0.06, -0.86)));
  rv = min(rv, length(q.xy - vec2(0.30, -0.62)));
  rv = min(rv, length(q.xy - vec2(0.49, -0.20)));
  rv = min(rv, length(q.xy - vec2(0.15, 0.50)));
  rv = min(rv, length(q.xy - vec2(0.27, 0.36)));
  plates += 0.005 * smoothstep(0.011, 0.004, rv);
  d -= plates * smoothstep(0.05, 0.25, q.z);

  // side discs (temple "ears")
  vec3 e = q - vec3(0.47, 0.14, -0.12);
  float disc = max(length(e.yz) - 0.16, abs(e.x) - 0.05);
  d = smin(d, disc + 0.015, 0.03);
  d = smax(d, -max(length(e.yz) - 0.11, -e.x - 0.03), 0.012);
  return d;
}

// engraved panel lines: shallow dark seams (no glow)
float seams(vec3 q){
  float s = 1e3;
  // fine etched lines on the larger plates
  s = min(s, seg2(q.xy, vec2(0.36, -0.12), vec2(0.50, -0.14)) - 0.0018);
  s = min(s, seg2(q.xy, vec2(0.33, -0.18), vec2(0.47, -0.21)) - 0.0018);
  s = min(s, seg2(q.xy, vec2(0.11, 0.36), vec2(0.19, 0.60)) - 0.0018);
  s = min(s, seg2(q.xy, vec2(0.06, -0.92), vec2(0.20, -0.86)) - 0.0018);

  return s;
}

// glowing groove lines (cut deep enough to reveal the core)
float grooves(vec3 q){
  // glowing seams across the face: keel line, under-eye blades, cheek panel
  float gf = max(abs(q.x) - 0.0052, max(-0.50 - q.y, q.y - 0.12));
  gf = min(gf, seg2(q.xy, vec2(0.10, -0.075), vec2(0.43, -0.03)) - 0.0052);
  gf = min(gf, seg2(q.xy, vec2(0.52, -0.28), vec2(0.21, -0.64)) - 0.0052);
  // centre crest light line
  float g = min(gf, max(abs(q.x) - 0.005, max(0.24 - q.y, q.y - 1.25)));
  // forehead chevron feathers
  // seams between every plate
  g = min(g, max(abs(q.x - 0.085 - 0.10 * (q.y - 0.25)) - 0.005, 0.22 - q.y));    // forehead channels beside the crest
  g = min(g, max(abs(q.x - 0.21 - 0.16 * (q.y - 0.25)) - 0.0052, 0.24 - q.y));
  g = min(g, max(abs(q.x - 0.34 - 0.20 * (q.y - 0.25)) - 0.0052, 0.20 - q.y));
  vec3 se = q - vec3(EYE_C.x, gEyeY, 0.0); se.xy = rot2(se.xy, gEyeA);
  g = min(g, abs(eyePoly(se.xy, 1.0) - 0.030) - 0.0052);                          // ring around each eye
  g = min(g, abs(q.y + 0.80) - 0.0052);                                             // jaw plate seam
  g = min(g, max(abs(q.x - 0.115) - 0.0052, q.y + 0.70));                           // jaw segments
  g = min(g, max(abs(q.x - 0.24) - 0.0052, max(q.y + 0.56, -0.85 - q.y)));         // jaw side seam
  // cheek feathers, concentric with the jaw line
  float r = length((q.xy - vec2(0.0, 0.10)) / vec2(0.62, 1.0));
  float lr = abs(mod(r - 0.70, 0.075) - 0.0375) * 0.62 - 0.0045;
  g = min(g, max(lr, max(max(0.70 - r, r - 0.93), max(max(-0.66 - q.y, q.y - 0.02), 0.2 - q.x))));
  g = min(g, seg2(q.xy, vec2(0.455, -0.02), vec2(0.285, -0.585)) - 0.0055); // tear line from the eye
  g = min(g, max(abs(q.x) - 0.0055, abs(q.y + 0.88) - 0.10));              // chin line
  g = min(g, seg2(q.xy, vec2(0.0, -0.52), vec2(0.13, -0.60)) - 0.0055);    // upper lip chevron
  return g;
}

float headAt(vec3 q, out float coreD){
  float d0 = headSolid(q);
  // grooves and seams only cut inward: far from the surface they can't matter
  if (d0 > 0.02){ coreD = d0 + 0.013; gGrooveD = min(gGrooveD, d0 + 0.04); return d0; }
  float front = 0.12 - q.z;                       // keep face lines on the face
  float g = max(grooves(q), front);
  float ring = abs(length(q.yz - vec2(0.14, -0.12)) - 0.135) - 0.005;
  ring = max(ring, 0.36 - q.x);
  g = min(g, ring);
  gGrooveD = min(gGrooveD, max(g, abs(d0)));
  float sm = max(seams(q), front);
  // crown plate seams run all the way over the skull
  vec3 cq = q - vec3(0.0, 0.28, -0.15);
  sm = min(sm, max(abs(dot(cq, normalize(vec3(1.0, 0.0, 0.25))) - 0.30) - 0.0035, 0.25 - cq.y));
  sm = min(sm, max(abs(dot(cq, normalize(vec3(0.0, 1.0, -0.9))) - 0.12) - 0.0035, cq.x - 0.30));
  float shell = smax(d0, -max(g, -d0 - 0.09), 0.004);
  shell = max(shell, -max(sm, -d0 - 0.007));
  coreD = d0 + 0.013;
  float crestCore = max(abs(q.x) - 0.004, sdEll(q - vec3(0.0, 0.20, -0.22), vec3(0.70, 0.95, 0.80)) + 0.014);
  coreD = min(coreD, max(crestCore, 0.26 - q.y));
  return shell;
}

float map(vec3 p){
  vec3 q = vec3(abs(p.x), p.y, p.z);
  float coreU, coreL;
  float d = 1e3, core = 1e3;
  float jawOff = gJaw;
  // cheap bound around the whole head (not the blades): skip the sculpt when far away
  float hb = sdEll(q - vec3(0.0, 0.06, -0.04), vec3(0.72, 1.24, 0.92));
  if (hb > 0.06){
    gGrooveD = min(gGrooveD, hb + 0.04);
    float bu0;
    float bl0 = blades(q, bu0);
    vec3 e0 = q - vec3(EYE_C.x + 0.02, gEyeY, 0.455);
    gEyeD = min(gEyeD, length(e0) - 0.1);
    return min(hb - 0.02, bl0);
  }
  if (q.y > MOUTH_Y - 0.06 - jawOff) {
    float du = headAt(q, coreU);
    du = max(du, MOUTH_Y - q.y);
    d = du; core = max(coreU, MOUTH_Y - 0.02 - q.y);
  }
  if (q.y < MOUTH_Y + 0.06) {
    vec3 ql = jawSpace(q);
    float dl = headAt(ql, coreL);
    dl = max(dl, ql.y - MOUTH_Y);
    d = min(d, dl); core = min(core, max(coreL, ql.y - MOUTH_Y + 0.02));
  }
  // the mouth slot and grille
  vec3 mq = q - vec3(0.0, MOUTH_Y - jawOff * 0.5, 0.50);
  float tip = clamp(q.x / 0.19, 0.0, 1.0);
  float slot = max(abs(mq.y + 0.035 * tip * tip) - (0.009 + jawOff * 0.5) * (1.0 - tip * tip), max(q.x - 0.19, abs(mq.z) - 0.25));
  gGrooveD = min(gGrooveD, max(slot, abs(mq.z + 0.0) - 0.12) + 0.004);
  d = smax(d, -slot, 0.004);
  // throat glow behind the mouth
  float throat = sdBox(mq + vec3(0.0, 0.0, 0.08), vec3(0.19, 0.03 + jawOff * 0.5, 0.02));
  core = min(core, throat);

  // outer sweeping blades (with a glow seam on their inner side)
  float bu;
  float bl = blades(q, bu);
  d = min(d, bl);
  {
    vec2 p1 = (q.xy - vec2(0.0, 0.02)) / vec2(0.84, 1.30);
    float e1 = abs((length(p1) - 1.0) * 0.84 * 0.95 + 0.036);
    float a1 = atan(p1.y, p1.x);
    float inside1 = max(a1 - 1.2, -0.85 - a1) * 0.5;
    gGrooveD = min(gGrooveD, max(max(e1, abs(q.z + 0.06 - 0.3 * p1.y * p1.y) - 0.06), inside1) + 0.01);
  }

  // glow source along the eye slit
  vec3 e = q - vec3(EYE_C.x + 0.02, gEyeY, 0.455);
  e.xy = rot2(e.xy, gEyeA);
  gEyeD = min(gEyeD, length(vec3(max(abs(e.x) - 0.13, 0.0), e.y * 1.5, e.z)));
  return min(d, core);
}

// material id at a hit: 0 dark obsidian, 1 chrome trim, 2 core (glow), 3 eye lens, 4 grille
float matAt(vec3 p, out vec2 eyeUV, out float side){
  vec3 q = vec3(abs(p.x), p.y, p.z);
  side = sign(p.x + 1e-5);
  float bu;
  if (blades(q, bu) < 0.004){ gBladeU = bu; return 6.0; }
  vec3 e = q - vec3(EYE_C.x, gEyeY, 0.0);
  e.xy = rot2(e.xy, gEyeA);
  eyeUV = e.xy;
  if (e.z < 0.451 && eyePoly(e.xy, mix(1.0, gOpen, 0.6)) < 0.0) return 3.0;
  float jawOff = gJaw;
  vec3 qq = q.y < MOUTH_Y ? jawSpace(q) : q;
  float core;
  float sh = headAt(qq, core);
  vec3 mq = q - vec3(0.0, MOUTH_Y - jawOff * 0.5, 0.50);
  float throat = sdBox(mq + vec3(0.0, 0.0, 0.10), vec3(0.14, 0.03 + jawOff * 0.5, 0.02));
  bool gapSide = abs(q.y - MOUTH_Y + jawOff * 0.4) < jawOff * 0.8 + 0.022 && q.x > 0.17;
  if (min(core, throat) < sh - 0.002 && min(core, throat) < 0.01 && !gapSide) return 2.0;
  float tipM = clamp(q.x / 0.19, 0.0, 1.0);
  float slotM = max(abs(mq.y + 0.035 * tipM * tipM) - (0.009 + jawOff * 0.5) * (1.0 - tipM * tipM), q.x - 0.19);
  if (slotM < 0.003 && mq.z < -0.012) return 7.0;
  float bx = mod(q.x + 0.021, 0.042) - 0.021;
  // chrome trim: crown blade, cheekbones, ear discs
  vec3 b = qq - vec3(0.215, gBrowY, 0.505); b.xy = rot2(b.xy, gBrowA); b.yz = rot2(b.yz, 0.30);
  if (browD(b) < 0.006) return 5.0;
  float trim = 1e3;
  vec3 ed = qq - vec3(0.47, 0.14, -0.12);
  trim = min(trim, max(length(ed.yz) - 0.16, abs(ed.x) - 0.05) + 0.015);
  if (trim < 0.012) return 1.0;
  // lower jaw plates are chrome too
  if (qq.y < -0.80 && qq.z > 0.0) return 1.0;
  return 0.0;
}

vec3 calcNormal(vec3 p){
  if (gCheap){
    const float e = 0.0012;
    float d0 = map(p);
    return normalize(vec3(map(p + vec3(e, 0.0, 0.0)), map(p + vec3(0.0, e, 0.0)), map(p + vec3(0.0, 0.0, e))) - d0);
  }
  const vec2 k = vec2(1.0, -1.0);
  const float h = 0.0012;
  return normalize(k.xyy * map(p + k.xyy * h) + k.yyx * map(p + k.yyx * h) + k.yxy * map(p + k.yxy * h) + k.xxx * map(p + k.xxx * h));
}

float calcAO(vec3 p, vec3 n){
  float occ = 0.0, sca = 1.0;
  for (int i = 0; i < 5; i++){
    float h = 0.012 + 0.07 * float(i) / 4.0;
    occ += (h - map(p + h * n)) * sca;
    sca *= 0.82;
  }
  return clamp(1.0 - 2.6 * occ, 0.0, 1.0);
}

float softShadow(vec3 ro, vec3 rd){
  float res = 1.0, t = 0.02;
  for (int i = 0; i < 10; i++){
    float h = map(ro + rd * t);
    res = min(res, 9.0 * h / t);
    t += clamp(h, 0.03, 0.15);
    if (res < 0.02 || t > 1.2) break;
  }
  return clamp(res, 0.0, 1.0);
}

// procedural studio: overhead softbox, two strip lights, a red horizon
vec3 envMap(vec3 r, float rough){
  // mostly black studio with a few narrow, very bright strip lights:
  // chrome reads as dark mirror metal with crisp white edge highlights
  float w = 0.01 + rough * 0.5;
  vec3 col = vec3(0.0015, 0.0015, 0.002);
  float azf = atan(r.x, r.z);                       // 0 = towards the camera
  float az = atan(r.x, -r.z);
  // two thin overhead strips
  col += vec3(1.0) * smoothstep(0.03 + w, 0.0, abs(r.x + 0.18) - 0.03) * smoothstep(0.55, 0.75, r.y) * 3.0;
  col += vec3(1.0) * smoothstep(0.02 + w, 0.0, abs(r.z - 0.10) - 0.015) * smoothstep(0.6, 0.85, r.y) * 1.6;
  col += vec3(1.0) * smoothstep(0.012 + w, 0.0, abs(r.x - 0.35 + 0.3 * r.z) - 0.006) * smoothstep(0.25, 0.5, r.y) * 2.0;
  col += vec3(1.0) * smoothstep(0.012 + w, 0.0, abs(r.x + 0.55 - 0.2 * r.z) - 0.006) * smoothstep(0.15, 0.45, r.y) * 1.6;
  // tall side strips (rim highlights on the silhouette and blade edges)
  col += vec3(0.95, 0.97, 1.0) * smoothstep(0.035 + w, 0.0, abs(abs(az) - 1.95)) * smoothstep(-0.5, 0.2, r.y) * (1.0 - smoothstep(0.8, 0.95, r.y)) * 2.6;
  // three thin front strips: sharp streaks across curved plates
  for (int i = 0; i < 5; i++){
    float sa = -1.0 + float(i) * 0.5 + 0.35 * r.y * (float(i) - 2.0) * 0.5;   // bowed strips: reflections follow the curvature
    float dd = (azf - sa) / (0.045 + w);
    float st = exp(-dd * dd) * step(0.0, r.z) * smoothstep(-0.75, -0.25, r.y) * (1.0 - smoothstep(0.35, 0.8, r.y));
    col += vec3(1.0) * st * (i == 2 ? 0.45 : 1.1);
  }
  // one thin low card so the jaw catches an edge
  col += vec3(0.9) * smoothstep(0.015 + w, 0.0, abs(r.y + 0.35) - 0.008) * smoothstep(1.0, 0.5, abs(azf)) * step(0.0, r.z) * 1.4;
  // the warm red internal light, reflected everywhere below the eyes
  col += uEnvTint * 0.005 * smoothstep(0.0, -0.8, r.y);
  float hz = exp(-pow((r.y + 0.15) / (0.05 + rough * 0.25), 2.0));
  col += uEnvTint * hz * 0.04;
  return col;
}

vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

// the slit eye: emission at eye-local coords
vec3 eyeEmission(vec2 e, float side, out float mask){
  float sd = eyePoly(e - vec2(0.004, 0.0), gOpen) + 0.0085;     // slit sits inside the socket
  float px = 0.002;
  mask = smoothstep(px, -px, sd);
  float core = smoothstep(-0.001, -0.011 * gOpen, sd);
  // pupil hot-spot following the cursor (mirrored per eye)
  vec2 hp = vec2(clamp(uGaze.x * side, -1.0, 1.0) * 0.07 + 0.01, -uGaze.y * 0.008);
  hp.x += uThink * sin(uTime * 3.4) * 0.08;
  vec2 dh = (e - hp) / vec2(0.04, 0.02);
  float hot = exp(-dot(dh, dh));
  float inten = 2.4 + 0.6 * uListen + 1.2 * uAngry;
  vec3 c = uCol * inten * 1.4;
  c = mix(c, uHot * 5.0, core * (0.75 + 0.2 * uAngry));
  c += uHot * hot * mask * 3.5;
  float halo = exp(-max(sd, 0.0) * 90.0);
  return c * mask + uCol * halo * 0.7 * inten * (1.0 - mask);
}

vec3 shadeHead(vec3 pw, vec3 ph, vec3 rdw, mat3 toWorld, float gd){
  vec3 nh = calcNormal(ph);
  vec3 n = toWorld * nh;
  vec2 eyeUV; float side;
  float mat = matAt(ph, eyeUV, side);
  vec3 v = -rdw;

  float breathe = 0.5 + 0.5 * sin(uTime * 1.3);
  float energy = (0.75 + 0.25 * breathe) * (1.0 + 0.6 * uListen + 0.9 * uAmp * uSpeak + 0.8 * uAngry) * uFlicker;

  if (mat > 6.5){
    // inside the mouth slot: dark, lit softly from within
    float taperM = 1.0 - pow(clamp(abs(ph.x) / 0.19, 0.0, 1.0), 1.5);
    return (uCol * (0.30 + 2.0 * uAmp * uSpeak) * energy + uHot * uAmp * uSpeak * 0.6 * taperM) * taperM;
  }
  if (mat > 1.5 && mat < 2.5){
    // the glowing core seen through the grooves
    float flow = 0.75 + 0.25 * sin(ph.y * 14.0 - uTime * 3.0 + abs(ph.x) * 6.0);
    vec3 qc = vec3(abs(ph.x), ph.y, ph.z);
    if (qc.y < MOUTH_Y) qc = jawSpace(qc);
    float gc = grooves(qc);
    float hotLine = smoothstep(-0.0028, -0.0050, gc);          // white-hot centre of each seam
    vec3 c = uCol * 5.5 * energy * flow + uHot * hotLine * 2.2 * energy;
    float mouth = smoothstep(-0.55, -0.66, ph.y) * smoothstep(-0.80, -0.68, ph.y);
    float taper = 1.0 - pow(clamp(abs(ph.x) / 0.19, 0.0, 1.0), 1.5);
    c = mix(c, uCol * 1.6 * energy * taper, mouth * (1.0 - uAmp * uSpeak));
    c += uHot * mouth * 2.0 * uAmp * uSpeak * taper * taper;
    return c;
  }

  // micro-scratch normal perturbation (directional streaks)
  vec3 sp = ph * vec3(160.0, 9.0, 160.0);
  float scr = hash12(floor(sp.xz + sp.y * 0.0)) ;
  float streak = smoothstep(0.985, 1.0, hash12(floor(vec2(ph.x * 220.0 + ph.y * 30.0, ph.z * 8.0 + ph.y * 3.0))));

  float rough; vec3 f0; vec3 base;
  if (mat > 2.5 && mat < 3.5){ rough = 0.06; f0 = vec3(0.05); base = vec3(0.0); }          // eye glass
  else if (mat > 0.5 && mat < 1.5){ rough = 0.18; f0 = vec3(0.45, 0.46, 0.5); base = vec3(0.0); }  // brushed steel accents
  else if (mat > 5.5){ rough = 0.05; f0 = vec3(0.75, 0.76, 0.80); base = vec3(0.0); }           // blades
  else if (mat > 4.5){ rough = 0.09; f0 = vec3(0.80, 0.81, 0.84); base = vec3(0.0); }           // brow
  else if (mat > 3.5){ rough = 0.3; f0 = vec3(0.25); base = vec3(0.0); }                     // grille
  else { rough = 0.075; f0 = vec3(0.90, 0.91, 0.94); base = vec3(0.0); }                     // polished silver chrome
  rough = clamp(rough + (scr - 0.5) * 0.01, 0.085, 1.0);

  float ao = gCheap ? gAOc : calcAO(ph, nh);
  if (!gCheap) gAOc = ao;
  vec3 col = vec3(0.0);
  float nv = max(dot(n, v), 1e-3);
  vec3 F = f0 + (1.0 - f0) * pow(1.0 - nv, 5.0);

  // environment reflection
  vec3 r = reflect(rdw, n);
  col += envMap(r, rough) * F * ao * mix(0.55, 1.0, ao);

  // key light (top-left softbox) with GGX + soft shadow
  vec3 L = normalize(vec3(-0.55, 0.8, 0.65));
  vec3 Lh = transpose(toWorld) * L;
  float nl = max(dot(n, L), 0.0);
  float sh = gCheap ? gShc : (nl > 0.0 ? softShadow(ph + nh * 0.004, Lh) : 0.0);
  if (!gCheap) gShc = sh;
  vec3 hv = normalize(L + v);
  float a2 = rough * rough * rough * rough;
  float nh2 = max(dot(n, hv), 0.0);
  float D = a2 / (PI * pow(nh2 * nh2 * (a2 - 1.0) + 1.0, 2.0));
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = nl / (nl * (1.0 - k) + k) * nv / (nv * (1.0 - k) + k);
  vec3 Fl = f0 + (1.0 - f0) * pow(1.0 - max(dot(hv, v), 0.0), 5.0);
  col += (D * G * Fl / (4.0 * nl * nv + 1e-3)) * nl * sh * vec3(1.0, 0.97, 0.95) * 2.2 * ao * ao;
  col += base * nl * sh;

  // coloured rim lights from behind, both sides
  for (int i = 0; i < 2; i++){
    vec3 Lr = normalize(vec3(i == 0 ? -1.0 : 1.0, 0.25, -0.55));
    vec3 hr = normalize(Lr + v);
    float nlr = max(dot(n, Lr), 0.0);
    float nhr = max(dot(n, hr), 0.0);
    float Dr = a2 / (PI * pow(nhr * nhr * (a2 - 1.0) + 1.0, 2.0));
    col += uEnvTint * min(Dr, 40.0) * nlr * 0.03 * (i == 0 ? 1.0 : 0.7) * ao * ao;
    col += uEnvTint * pow(1.0 - nv, 6.0) * nlr * 0.6;
  }

  // red light spilling out of nearby grooves and eyes onto the metal
  // light leaking onto mirror chrome is weak (no diffuse), so keep spill subtle on silver
  float spillK = (mat < 0.5 || mat > 4.5) ? 0.18 : 1.0;
  col += uCol * exp(-gd * 140.0) * 0.30 * energy * ao * spillK;
  vec3 qe = vec3(abs(ph.x), ph.y, ph.z) - vec3(EYE_C.x, gEyeY, 0.47);
  col += uCol * exp(-length(qe * vec3(0.6, 1.4, 1.0)) * 18.0) * 1.1 * energy * (0.5 + 0.5 * gOpen) * spillK;
  // the centre of the face glows warmest
  col += uCol * exp(-length(vec3(ph.x * 1.4, ph.y + 0.12, ph.z - 0.45)) * 6.0) * 0.10 * energy * ao * spillK;
  // up-light from the mouth while speaking
  col += uCol * exp(-length(vec3(ph.x, ph.y - MOUTH_Y, ph.z - 0.5)) * 9.0) * uAmp * uSpeak * 0.5 * spillK;

  if (mat > 5.5){
    col += uCol * exp(-gBladeU * 16.0) * 1.3 * energy;
    col += vec3(0.9, 0.92, 1.0) * smoothstep(0.82, 1.0, gBladeU) * pow(1.0 - nv, 2.0) * 1.2;
  }
  if (mat > 2.5 && mat < 3.5){
    float msk;
    col += eyeEmission(eyeUV, side, msk) * energy * (0.85 + 0.15 * uFlicker);
  }

  // thinking: a scan line sweeping down the face
  float scanY = 0.95 - mod(uTime * 0.9, 2.4);
  col += mix(uCol, uHot, 0.3) * exp(-abs(ph.y - scanY) * 90.0) * uThink * 2.0 * smoothstep(0.0, 0.3, ph.z + 0.3);

  return col;
}

// ---------- per-frame globals ----------
vec3 gRo; mat3 gToWorld, gToHead; vec3 gRoh; float gPx;

// one sub-pixel sample of the head: rgb (premultiplied over transparent) and coverage
// edge = 1 when the sample sits on a silhouette or a seam (needs supersampling)
vec4 headSample(vec2 uv, float tStart, int maxSteps, out float edge, out float depth, out vec3 glowOut){
  edge = 0.0; depth = 50.0; glowOut = vec3(0.0);
  vec3 rd = normalize(vec3(uv, -FOCAL));
  vec3 rdh = gToHead * rd;
  vec3 bR = vec3(1.02, 1.50, 1.0);
  vec3 o = gRoh / bR, dd2 = rdh / bR;
  float A = dot(dd2, dd2), B = dot(o, dd2), C = dot(o, o) - 1.0;
  float disc = B * B - A * C;
  if (disc <= 0.0) return vec4(0.0);
  float sq = sqrt(disc);
  float t0 = max((-B - sq) / A, 0.0), t1 = (-B + sq) / A;
  float tt = max(t0, tStart);
  bool hit = false;
  float dmin = 1e3, tmin = 0.0;
  float eg = 0.0, gg = 0.0, gw = 0.0;
  for (int i = 0; i < maxSteps; i++){
    vec3 p = gRoh + rdh * tt;
    gEyeD = 1e3; gGrooveD = 1e3;
    float d = map(p);
    float stepL = max(d, 0.004);
    eg += exp(-gEyeD * 48.0) * stepL;
    gg += exp(-gGrooveD * 170.0) * stepL;          // tight, hot layer
    gw += exp(-gGrooveD * 28.0) * stepL;           // soft, wide layer
    if (d < dmin){ dmin = d; tmin = tt; }
    if (d < 0.0005 * tt){ hit = true; break; }
    tt += d * 0.95;
    if (tt > t1) break;
  }
  float energy = (0.8 + 0.2 * sin(uTime * 1.3)) * (1.0 + 0.5 * uListen + 0.6 * uAmp * uSpeak + 0.6 * uAngry) * uFlicker;
  glowOut = uCol * (eg * 3.6 * (0.4 + 0.6 * gOpen) + gg * 0.30 + gw * 0.004) * energy;
  glowOut += uHot * (eg * eg * 1.5 * gOpen + gg * gg * 0.6) * energy;
  vec3 col = vec3(0.0);
  float pixW = 1.6 * gPx / FOCAL;
  float a = 0.0;
  if (hit || dmin < pixW * tmin){
    float th = hit ? tt : tmin;
    vec3 ph = gRoh + rdh * th;
    if (!hit){ gEyeD = 1e3; gGrooveD = 1e3; map(ph); }   // on a hit, the last march step already filled these
    float gd = gGrooveD;
    vec3 pw = gToWorld * ph + uHeadPos;
    vec3 hc = shadeHead(pw, ph, rd, gToWorld, gd);
    a = hit ? 1.0 : clamp(1.0 - dmin / (pixW * tmin), 0.0, 1.0);
    col = hc * a + col;
    depth = th;
    if (!hit || gd < pixW * th * 1.2) edge = 1.0;
  } else if (dmin < pixW * tmin * 2.0) { edge = 1.0; depth = tmin; }
  return vec4(col, a);
}

vec3 agxContrast(vec3 x){ vec3 x2 = x * x; vec3 x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
// AgX filmic tone mapping with a punchy look: smooth highlight roll-off, no clipping
vec3 agxTonemap(vec3 c){
  const mat3 M = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 Mi = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  const float mn = -12.47393, mx = 4.026069;
  c = M * c;
  c = clamp(log2(max(c, vec3(1e-10))), mn, mx);
  c = (c - mn) / (mx - mn);
  c = agxContrast(c);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, 0.0), vec3(1.30));
  c = l + 1.2 * (c - l);
  c = Mi * c;
  return clamp(c, 0.0, 1.0);
}

void main(){
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = (frag - 0.5 * uRes) / uRes.y * 2.0;   // -1..1 vertically
  float t = uTime;

  gBrowA = 0.30 + uAngry * 0.24;
  gBrowY = 0.14 - uAngry * 0.04;
  gEyeA  = 0.21 + uAngry * 0.13;
  gEyeY  = EYE_C.y - uAngry * 0.012;
  gJaw   = uSpeak * uAmp * 0.095;
  gOpen  = clamp((1.0 + 0.25 * uListen - 0.45 * uAngry) * (1.0 - uBlink), 0.0, 1.4);

  gRo = vec3(0.0, 0.0, 4.4);
  float cy = cos(uHeadRot.x), sy = sin(uHeadRot.x);
  float cp = cos(uHeadRot.y), sp = sin(uHeadRot.y);
  float cr = cos(uHeadRot.z), sr = sin(uHeadRot.z);
  mat3 Ry = mat3(cy, 0.0, -sy,  0.0, 1.0, 0.0,  sy, 0.0, cy);
  mat3 Rx = mat3(1.0, 0.0, 0.0,  0.0, cp, sp,  0.0, -sp, cp);
  mat3 Rz = mat3(cr, sr, 0.0,  -sr, cr, 0.0,  0.0, 0.0, 1.0);
  gToWorld = Ry * Rx * Rz;
  gToHead = transpose(gToWorld);
  gRoh = gToHead * (gRo - uHeadPos);
  gPx = 2.0 / uRes.y;
  float px = gPx;

  // ---------- background: refined HUD ring, ripples, embers ----------
  vec3 bg = vec3(0.0);
  float r = length(uv - vec2(0.0, 0.02));
  float ang = atan(uv.y, uv.x);
  float ringR = 0.90;
  float rot = t * 0.06;
  float segF = (ang + rot) / (2.0 * PI) * 9.0;
  float arcs = step(0.18, fract(segF)) * step(fract(segF), 0.62) * (0.35 + 0.65 * hash12(vec2(floor(segF), 3.0)));
  float thin = smoothstep(px * 0.9, 0.0, abs(r - ringR)) * 0.6;
  float thick = smoothstep(px * 1.2, 0.0, abs(r - ringR - 0.03) - 0.0015) * arcs;
  float tickA = fract((ang - rot * 0.5) / (2.0 * PI) * 120.0);
  float ticks = smoothstep(px * 1.0, 0.0, abs(tickA - 0.5) / 120.0 * 2.0 * PI * r - 0.0006) * step(abs(r - 0.94), 0.008);
  float major = step(0.6, fract((ang - rot * 0.5) / (2.0 * PI) * 12.0 + 0.04));
  ticks *= mix(0.3, 1.0, major);
  float halo = (thin * 0.10 + thick * 0.16 + ticks * 0.20) * uHalo;
  halo *= 0.8 + 0.2 * sin(t * 1.3) + 0.4 * uAngry;
  for (int i = 0; i < 3; i++){
    float ph = fract(t * 0.6 + float(i) / 3.0);
    float rr = 0.55 + ph * 0.6;
    halo += smoothstep(px * 1.4, 0.0, abs(r - rr)) * (1.0 - ph) * uListen * 0.7;
  }
  float sweepA = mod(ang + t * 2.6, 2.0 * PI);
  halo += smoothstep(px * 2.0, 0.0, abs(r - ringR) - 0.003) * exp(-sweepA * 2.5) * uThink * 2.2;
  float back = exp(-pow(length((uv - vec2(0.0, 0.05)) * vec2(1.35, 1.0)) / 0.55, 2.0));
  bg += uCol * back * (0.09 + 0.03 * sin(t * 1.3) + 0.05 * uAmp * uSpeak + 0.04 * uAngry);
  bg += uCol * halo;
  // embers: few and small; the rare near ones are soft and out of focus
  for (int i = 0; i < 2; i++){
    float sc = 7.0 + float(i) * 8.0;
    vec2 g = uv * sc - vec2(0.0, t * (0.22 + 0.14 * float(i))) + float(i) * 13.1;
    vec2 id = floor(g);
    float h = hash12(id + float(i) * 7.7);
    if (h > 0.84){
      vec2 o = vec2(hash12(id + 3.1), hash12(id + 9.4)) * 0.6 + 0.2;
      o += 0.10 * vec2(sin(t * 0.7 + h * 30.0), cos(t * 0.5 + h * 20.0));
      float dd = length(fract(g) - o);
      float tw = 0.55 + 0.45 * sin(t * 2.0 + h * 50.0);
      float fade = smoothstep(1.1, 0.55, length(uv * vec2(1.2, 0.85)));
      bool near = i == 0 && h > 0.965;
      float spot = near ? smoothstep(0.16, 0.0, dd) * 0.22 : smoothstep(0.022 + 0.12 * (h - 0.84), 0.0, dd);
      bg += mix(uCol, uHot, 0.3 + 0.5 * fract(h * 7.0)) * spot * tw * fade * (0.8 + 0.5 * uAmp * uSpeak + 0.3 * uThink);
    }
  }
  bg *= smoothstep(1.0, 0.9, max(abs(uv.x), abs(uv.y)));

  // ---------- the head: one sample, plus 3 rotated-grid samples on edges ----------
  float e0, z0; vec3 glow0, gx;
  vec4 h0 = headSample(uv, 0.0, 80, e0, z0, glow0);
  float dzw = fwidth(z0);
  float daw = fwidth(h0.a);
  bool edge = e0 > 0.5 || dzw > 0.06 || daw > 0.05;
  vec4 hs = h0;
  if (edge){
    // sub-samples start marching just in front of the centre hit: a few steps each
    float e1, z1;
    float ts = z0 < 49.0 ? z0 - 0.08 : 0.0;
    gCheap = true;
    int ns = ts > 0.0 ? 28 : 64;
    hs += headSample(uv + vec2( 0.40,  0.20) * px * 0.5, ts, ns, e1, z1, gx);
    hs += headSample(uv + vec2(-0.20, -0.40) * px * 0.5, ts, ns, e1, z1, gx);
    hs *= 1.0 / 3.0;
  }
  vec3 col = bg * (1.0 - hs.a) + hs.rgb + glow0;
  float alpha = hs.a;

  // eye bloom: a wide, low halo plus a tight hot core, with a faint chromatic fringe
  float eyeE = (0.8 + 0.2 * sin(t * 1.3)) * (1.0 + 0.4 * uListen + 0.7 * uAngry) * uFlicker * (0.25 + 0.75 * gOpen);
  for (int i = 0; i < 2; i++){
    vec3 ec = vec3((i == 0 ? -1.0 : 1.0) * (EYE_C.x + 0.03), gEyeY, 0.46);
    vec3 ew = gToWorld * ec + uHeadPos;
    vec2 es = ew.xy / (gRo.z - ew.z) * FOCAL;
    vec2 dv = uv - es;
    vec2 wq = dv * vec2(2.4, 3.4);
    float wide = exp(-dot(wq, wq));
    vec2 q1 = dv * vec2(10.0, 20.0), q2 = dv * vec2(10.6, 21.2), q3 = dv * vec2(11.4, 22.8);
    vec3 tight = vec3(exp(-dot(q1, q1)), exp(-dot(q2, q2)), exp(-dot(q3, q3)));
    float streak = exp(-abs(dv.y) * 220.0) * exp(-abs(dv.x) * 3.6) * smoothstep(1.0, 0.8, abs(uv.x));
    col += uCol * (wide * 0.05 + tight.r * 0.40 + streak * 0.08) * eyeE;
    col += uHot * tight * tight * 0.35 * eyeE;
  }

  // filmic grade: AgX (already display-referred), subtle vignette, fine grain
  col = agxTonemap(col * 1.25);
  col *= mix(1.0, 0.86, smoothstep(0.55, 1.45, length(uv)));
  col = max(col - 1.0 / 255.0, 0.0);
  float a = max(alpha, clamp(max(col.r, max(col.g, col.b)) * 1.05, 0.0, 1.0));
  col = min(col, vec3(a));
  float n = hash12(frag + fract(t * 7.13) * 117.0) - 0.5;
  col += n * (0.015 * alpha + 1.0 / 255.0) * a;
  outColor = vec4(clamp(col, 0.0, a), a);
}`;

const THEMES = {
  ultron: { col: [1.0, 0.032, 0.012], hot: [1.0, 0.50, 0.34], env: [0.9, 0.05, 0.02] },
  jarvis: { col: [0.05, 0.42, 1.0], hot: [0.75, 0.92, 1.0], env: [0.08, 0.32, 0.9] },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;

export function createFace(canvas, opts = {}) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: !!opts.preserve, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is not available');

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.bindAttribLocation(prog, 0, 'aPos');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const U = {};
  for (const n of ['uRes', 'uTime', 'uListen', 'uThink', 'uSpeak', 'uAmp', 'uAngry', 'uBlink', 'uFlicker', 'uHalo', 'uGaze', 'uHeadRot', 'uHeadPos', 'uCol', 'uHot', 'uEnvTint']) U[n] = gl.getUniformLocation(prog, n);

  let theme = THEMES[opts.theme] || THEMES.ultron;
  const themeCur = { col: [...theme.col], hot: [...theme.hot], env: [...theme.env] };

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

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    const frameMs = now - last;
    last = now;
    if (!opts.preserve && !opts.scale) {
      // adaptive resolution: keep the frame rate up on slower machines
      if (frameMs > 22) slow++; else slow = Math.max(0, slow - 1);
      if (frameMs < 15) fast++; else fast = 0;
      if (slow > 30 && scale > 1) { scale = Math.max(1, scale - 0.25); slow = 0; resize(); }
      if (fast > 600 && scale < maxScale) { scale = Math.min(maxScale, scale + 0.25); fast = 0; resize(); }
    }
    const t = (now - start) / 1000;
    const k = 1 - Math.exp(-dt * 7);
    const kf = 1 - Math.exp(-dt * 16);
    cur.listen = lerp(cur.listen, target.state === 'listening' ? 1 : 0, k);
    cur.think = lerp(cur.think, target.state === 'thinking' ? 1 : 0, k);
    cur.speak = lerp(cur.speak, target.state === 'speaking' ? 1 : 0, k);
    cur.angry = lerp(cur.angry, target.angry, k);
    cur.amp = lerp(cur.amp, target.amp, kf);
    cur.gx = lerp(cur.gx, target.gx, kf);
    cur.gy = lerp(cur.gy, target.gy, kf);
    cur.hx = lerp(cur.hx, target.gx, k * 0.5);
    cur.hy = lerp(cur.hy, target.gy, k * 0.5);

    // blink every few seconds (not mid-sentence, not when frozen for screenshots)
    let blink = 0;
    if (!opts.preserve) {
      if (blinkT < 0 && now > blinkAt && target.state !== 'speaking') blinkT = 0;
      if (blinkT >= 0) {
        blinkT += dt;
        blink = Math.sin(clamp(blinkT / 0.16, 0, 1) * Math.PI);
        if (blinkT > 0.16) { blinkT = -1; blinkAt = now + 2500 + Math.random() * 4000; }
      }
    }
    // flicker: barely there when calm, nervy when angry
    const n1 = Math.sin(t * 37.0) * Math.sin(t * 23.3 + 1.7);
    const flicker = 1 + 0.025 * n1 + cur.angry * (0.12 * n1 + (Math.random() < 0.04 ? -0.25 : 0));
    const tremble = cur.angry * 0.006;
    const sway = Math.sin(t * 0.45) * 0.03;
    const yaw = cur.hx * 0.30 + sway + (Math.random() - 0.5) * tremble * 2;
    const pitch = cur.hy * 0.16 + Math.sin(t * 0.8) * 0.012 - cur.angry * 0.05;
    const roll = Math.sin(t * 0.33) * 0.012 + (Math.random() - 0.5) * tremble;
    const bob = Math.sin(t * 1.3) * 0.012;

    for (const key of ['col', 'hot', 'env']) for (let i = 0; i < 3; i++) themeCur[key][i] = lerp(themeCur[key][i], theme[key][i], k);

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform1f(U.uTime, t);
    gl.uniform1f(U.uListen, cur.listen);
    gl.uniform1f(U.uThink, cur.think);
    gl.uniform1f(U.uSpeak, cur.speak);
    gl.uniform1f(U.uAmp, cur.amp);
    gl.uniform1f(U.uAngry, cur.angry);
    gl.uniform1f(U.uBlink, blink);
    gl.uniform1f(U.uFlicker, flicker);
    gl.uniform1f(U.uHalo, opts.halo === false ? 0 : 1);
    gl.uniform2f(U.uGaze, cur.gx, cur.gy);
    gl.uniform3f(U.uHeadRot, yaw, -pitch, roll);
    gl.uniform3f(U.uHeadPos, 0, 0.07 + bob + (Math.random() - 0.5) * tremble, 0);
    gl.uniform3fv(U.uCol, themeCur.col);
    gl.uniform3fv(U.uHot, themeCur.hot);
    gl.uniform3fv(U.uEnvTint, themeCur.env);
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
    setTheme(name) { if (THEMES[name]) theme = THEMES[name]; },
    get state() { return { ...target }; },
    renderOnce() { frame(performance.now()); },
    get scale() { return scale; },
    // measures GPU time per frame (forces the GPU to finish each frame)
    benchmark(frames = 120) {
      const px = new Uint8Array(4);
      frame(performance.now()); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) { frame(performance.now()); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      return (performance.now() - t0) / frames;
    },
    dispose() { stopped = true; cancelAnimationFrame(raf); ro.disconnect(); gl.deleteProgram(prog); gl.deleteBuffer(buf); },
  };
}
