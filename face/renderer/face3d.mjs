// The Ultron face: an ORIGINAL design (not Marvel's Ultron).
// An armoured robot head built from separate gunmetal plates: a heavy brow,
// a centre crest, faceted cheek plates, swept-back temple fins and a narrow,
// hinged jaw. The plates float over a dark inner skull whose red glow shows
// through every seam, the deep eye sockets and the mouth grille.
//
//   createFace(canvas) -> { setState, setMood, setAmplitude, setGaze, setTheme, dispose }
//   states: idle | listening | thinking | speaking      moods: calm | angry
//
// Everything is built in code (no models, no textures to download), so it also
// works with the Wi-Fi off.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const V3 = THREE.Vector3;

// Keeps the window see-through after bloom: glow becomes partly opaque, empty space stays clear.
const AlphaFromGlow = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); float m = max(c.r, max(c.g, c.b)); float a = clamp(max(c.a, m), 0.0, 1.0); gl_FragColor = vec4(min(c.rgb, vec3(a)), a); }',
};

const THEMES = {
  ultron: { main: new THREE.Color(1.0, 0.025, 0.02), hot: new THREE.Color(1.0, 0.55, 0.4), angry: new THREE.Color(1.0, 0.0, 0.005), env: [1.0, 0.08, 0.04] },
  jarvis: { main: new THREE.Color(0.12, 0.5, 1.0), hot: new THREE.Color(0.65, 0.9, 1.0), angry: new THREE.Color(1.0, 0.5, 0.15), env: [0.15, 0.4, 0.9] },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const HALF = Math.PI / 2;

// --- head shape -----------------------------------------------------------
// The head is described in (a, y): a is the angle round the head (0 = the
// middle of the face, +-1 = the sides, +-2 = the back), y is the height
// (-1.26 at the chin, 1.15 at the crown). Every plate, eye and vent is placed
// in these coordinates so they all sit on the same surface.
function keys(list) {
  const f = (y) => {
    if (y <= list[0][0]) return list[0][1];
    for (let i = 1; i < list.length; i++) {
      if (y <= list[i][0]) { const [y0, v0] = list[i - 1], [y1, v1] = list[i]; return v0 + (v1 - v0) * (y - y0) / (y1 - y0); }
    }
    return list[list.length - 1][1];
  };
  return (y) => (f(y - 0.03) + f(y) + f(y + 0.03)) / 3; // linear with slightly softened corners
}
const Y0 = -1.26, Y1 = 1.15;
const cap = (y) => (y > 0.55 ? Math.sqrt(Math.max(0, 1 - ((y - 0.55) / (Y1 - 0.55)) ** 3)) : 1)
  * (y < -1.08 ? Math.sqrt(Math.max(0, 1 - ((y + 1.08) / (Y0 + 1.08)) ** 2)) : 1);
// half-width: narrow chin, angular jaw corner, wide cheekbones and temples
const WIDTH = keys([[-1.26, 0.12], [-1.12, 0.15], [-0.58, 0.58], [-0.32, 0.66], [0.05, 0.79], [0.45, 0.72], [0.8, 0.64], [1.15, 0.5]]);
const FRONT = keys([[-1.26, 0.5], [-1.1, 0.56], [-0.62, 0.74], [-0.2, 0.8], [0.2, 0.83], [0.5, 0.84], [1.15, 0.8]]);
const BACK = keys([[-1.26, 0.2], [-1.1, 0.3], [-0.62, 0.55], [-0.2, 0.78], [0.2, 0.92], [0.5, 0.95], [1.15, 0.86]]);
const ell = (u, v, inner = 0.6) => smooth(1, inner, Math.hypot(u, v));

function S(a, y) {
  const th = a * HALF, s = Math.sin(th), c = Math.cos(th), e = 2 / 2.5;
  const k = cap(y);
  const x = WIDTH(y) * k * Math.sign(s) * Math.pow(Math.abs(s), e);
  let z = (c > 0 ? FRONT(y) : BACK(y)) * k * Math.sign(c) * Math.pow(Math.abs(c), e);
  const f = smooth(0.0, 0.55, c);
  if (f > 0) {
    const A = Math.abs(a);
    let dz = 0.12 * Math.max(0, 1 - A / 0.62) * smooth(-1.3, -1.0, y) * (1 - smooth(0.75, 1.1, y)); // V-shaped keel
    dz -= 0.17 * ell((A - 0.3) / 0.24, (y - 0.09) / 0.125, 0.55);  // deep eye sockets
    dz -= 0.09 * ell(A / 0.3, (y + 0.645) / 0.07, 0.5);              // mouth recess
    dz -= 0.05 * ell((A - 0.48) / 0.24, (y + 0.36) / 0.24);          // hollow under the cheekbone
    z += dz * f * k;
  }
  return new V3(x, y, z);
}

function surface(a, y) {
  const e = 0.004;
  const p = S(a, y);
  const da = S(a + e, y).sub(S(a - e, y));
  const dy = S(a, y + e).sub(S(a, y - e));
  const n = new V3().crossVectors(da, dy).normalize();
  return { p, n };
}

function skullGeometry(SA = 160, SY = 110) {
  const pos = [], glow = [], idx = [];
  for (let j = 0; j <= SY; j++) {
    const y = lerp(Y0, Y1, j / SY);
    for (let i = 0; i <= SA; i++) {
      const a = lerp(-2, 2, i / SA);
      const p = S(a, y);
      pos.push(p.x, p.y, p.z);
      // only the face glows; the back of the skull stays dark
      // only the face glows (the back and top stay dark); the eye sockets stay dim so the eyes pop
      const A = Math.abs(a);
      const socket = ell((A - 0.32) / 0.4, (y - 0.09) / 0.2, 0.8);
      const mouthArea = ell(A / 0.4, (y + 0.57) / 0.1, 0.5) * (1 - ell(A / 0.3, (y + 0.645) / 0.025, 0.4)); // dark round the mouth slot
      const jawCorner = smooth(0.4, 0.52, A) * smooth(-0.3, -0.42, y);
      glow.push(smooth(0.3, 0.7, Math.cos(a * HALF)) * (1 - smooth(0.7, 0.95, y)) * smooth(-0.92, -0.74, y) * (1 - 0.94 * socket) * (1 - 0.85 * mouthArea) * (1 - jawCorner) * (1 - 0.75 * ell(A / 0.22, (y + 0.86) / 0.2)) * (1 - 0.65 * ell((A - 0.35) / 0.33, (y - 0.36) / 0.06, 0.3)) * (1 - 0.8 * ell((A - 0.64) / 0.07, (y - 0.33) / 0.08)));
    }
  }
  for (let j = 0; j < SY; j++) for (let i = 0; i < SA; i++) {
    const r = SA + 1, q = j * r + i;
    idx.push(q, q + 1, q + r + 1, q, q + r + 1, q + r);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('glow', new THREE.Float32BufferAttribute(glow, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// --- armour plates ----------------------------------------------------------
// A plate is a four-cornered patch of the head surface, lifted off the skull,
// with a chamfered top edge and side walls that sink back into the skull.
// Faces are flat-shaded so each plate reads as cut, faceted metal.
class Mesher {
  constructor(origin = new V3()) { this.pos = []; this.uv = []; this.nrm = []; this.o = origin; }
  // na/nb/nc: optional smooth normals; without them the triangle is flat-shaded
  tri(a, b, c, ua, ub, uc, na, nb, nc) {
    const f = new V3().subVectors(b, a).cross(new V3().subVectors(c, a)).normalize();
    if (na && f.dot(na) < 0) { [b, c] = [c, b]; [ub, uc] = [uc, ub]; [nb, nc] = [nc, nb]; f.negate(); }
    for (const p of [a, b, c]) this.pos.push(p.x - this.o.x, p.y - this.o.y, p.z - this.o.z);
    for (const n of na ? [na, nb, nc] : [f, f, f]) this.nrm.push(n.x, n.y, n.z);
    this.uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  }
  quad(a, b, c, d, ua, ub, uc, ud, na, nb, nc, nd) { this.tri(a, b, c, ua, ub, uc, na, nb, nc); this.tri(a, c, d, ua, uc, ud, na, nc, nd); }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    return g;
  }
}

const bilerp = (c, s, t) => [
  lerp(lerp(c[0][0], c[1][0], s), lerp(c[3][0], c[2][0], s), t),
  lerp(lerp(c[0][1], c[1][1], s), lerp(c[3][1], c[2][1], s), t),
];
function platePoint(c, s, t, h) { const [a, y] = bilerp(c, s, t); const { p, n } = surface(a, y); return p.addScaledVector(n, h); }

function addPlate(m, c, { lift = 0.04, thick = 0.1, bevel = 0.02, res = 0.07, flat = 0.55 } = {}) {
  const lenS = platePoint(c, 0, 0.5, 0).distanceTo(platePoint(c, 1, 0.5, 0));
  const lenT = platePoint(c, 0.5, 0, 0).distanceTo(platePoint(c, 0.5, 1, 0));
  const NS = Math.max(2, Math.round(lenS / res)), NT = Math.max(2, Math.round(lenT / res));
  const ms = Math.min(0.3, bevel / lenS), mt = Math.min(0.3, bevel / lenT);
  const sAt = (i) => ms + (1 - 2 * ms) * i / NS, tAt = (j) => mt + (1 - 2 * mt) * j / NT;
  // the top is a smooth panel, flattened a little towards the plate's average direction
  const pn = new V3();
  for (const [s0, t0] of [[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]]) { const [a, y] = bilerp(c, s0, t0); pn.add(surface(a, y).n); }
  pn.normalize();
  const top = [], tn = [];
  for (let j = 0; j <= NT; j++) for (let i = 0; i <= NS; i++) {
    const [a, y] = bilerp(c, sAt(i), tAt(j));
    const { p, n } = surface(a, y);
    top.push(p.addScaledVector(n, lift));
    tn.push(n.multiplyScalar(1 - flat).addScaledVector(pn, flat).normalize());
  }
  const T = (i, j) => top[j * (NS + 1) + i], N = (i, j) => tn[j * (NS + 1) + i];
  const uv = (i, j) => [i / NS, j / NT];
  for (let j = 0; j < NT; j++) for (let i = 0; i < NS; i++) m.quad(T(i, j), T(i + 1, j), T(i + 1, j + 1), T(i, j + 1), uv(i, j), uv(i + 1, j), uv(i + 1, j + 1), uv(i, j + 1), N(i, j), N(i + 1, j), N(i + 1, j + 1), N(i, j + 1));
  // the rim: inner top edge -> chamfer -> wall
  const loop = [];
  for (let i = 0; i <= NS; i++) loop.push([i, 0]);
  for (let j = 1; j <= NT; j++) loop.push([NS, j]);
  for (let i = NS - 1; i >= 0; i--) loop.push([i, NT]);
  for (let j = NT - 1; j >= 0; j--) loop.push([0, j]);
  const ring = loop.map(([i, j]) => {
    const sb = i === 0 ? 0 : i === NS ? 1 : sAt(i), tb = j === 0 ? 0 : j === NT ? 1 : tAt(j);
    return { inner: T(i, j), edge: platePoint(c, sb, tb, lift - bevel * 0.75), bot: platePoint(c, sb, tb, lift - thick), uv: uv(i, j) };
  });
  for (let k = 0; k < ring.length - 1; k++) {
    const A = ring[k], B = ring[k + 1];
    m.quad(A.inner, B.inner, B.edge, A.edge, A.uv, B.uv, B.uv, A.uv);
    m.quad(A.edge, B.edge, B.bot, A.bot, A.uv, B.uv, B.uv, A.uv);
  }
}
const mirror = (c) => c.map(([a, y]) => [-a, y]).reverse();
const both = (c) => [c, mirror(c)];

// [corners in (a, y)], options. Corners go round the plate.
const STATIC_PLATES = [
  // centre crest from the brow line over the top of the head
  ...[[0.4, 0.62, 0.07], [0.645, 0.87, 0.06], [0.895, 1.13, 0.05]].flatMap(([y0, y1, l]) =>
    both([[0.009, y0], [0.07, y0 + 0.03], [0.06, y1 + 0.02], [0.009, y1]]).map((c) => [c, { lift: l, bevel: 0.014 }])),
  // forehead plates
  ...both([[0.09, 0.4], [0.62, 0.4], [0.565, 0.84], [0.09, 0.97]]).map((c) => [c, { lift: 0.035 }]),
  // upper skull plates
  ...both([[0.09, 0.995], [0.58, 0.865], [1.25, 0.84], [0.07, 1.14]]).map((c) => [c, { lift: 0.03 }]),
  // temple plates
  ...both([[0.665, 0.25], [1.25, 0.24], [1.25, 0.815], [0.585, 0.84]]).map((c) => [c, { lift: 0.035 }]),
  // nose keel
  ...[0, 1, 2, 3].flatMap((k) => {
    const yt = 0.38 - k * 0.222, yb = yt - 0.2, w = (y) => 0.04 + (0.38 - y) * 0.05;
    return both([[0.009, yt], [w(yt), yt + 0.045], [w(yb), yb + 0.045], [0.009, yb]]).map((c) => [c, { lift: 0.075 - k * 0.008, bevel: 0.016 }]);
  }),
  // cheek plates under the eyes
  ...both([[0.105, -0.055], [0.56, -0.055], [0.49, -0.45], [0.105, -0.52]]).map((c) => [c, { lift: 0.045 }]),
  // cheekbone blades
  ...both([[0.615, 0.21], [0.87, 0.21], [0.8, -0.44], [0.53, -0.47]]).map((c) => [c, { lift: 0.09, thick: 0.15 }]),
  // side plates
  ...both([[0.895, 0.21], [1.25, 0.21], [1.22, -0.46], [0.83, -0.44]]).map((c) => [c, { lift: 0.035 }]),
  // muzzle plates either side of the mouth
  ...both([[0.105, -0.545], [0.5, -0.475], [0.52, -0.575], [0.1, -0.6]]).map((c) => [c, { lift: 0.035, bevel: 0.012 }]),
  // back of the head
  ...both([[1.27, 0.82], [1.99, 0.86], [1.99, -0.6], [1.25, -0.5]]).map((c) => [c, { lift: 0.025, res: 0.12 }]),
  ...both([[1.27, 0.85], [1.99, 0.88], [1.99, 1.12], [0.1, 1.15]]).map((c) => [c, { lift: 0.02, res: 0.12 }]),
];
// brows tilt for the angry face, so each is its own mesh
const BROWS = [[0.05, 0.165], [0.6, 0.265], [0.645, 0.385], [0.05, 0.36]];
const JAW_PLATES = [
  [[[-0.13, -0.69], [0.13, -0.69], [0.075, -1.2], [-0.075, -1.2]], { lift: 0.055 }], // chin
  ...both([[0.155, -0.68], [0.53, -0.6], [0.5, -0.86], [0.1, -1.17]]).map((c) => [c, { lift: 0.045 }]),
  ...both([[0.56, -0.5], [0.86, -0.48], [0.82, -0.8], [0.54, -0.84]]).map((c) => [c, { lift: 0.04 }]),
];

// A dark studio used only for reflections: soft white boxes for the gunmetal
// highlights, coloured strips behind for the rim.
function buildEnvironment(renderer, rgb) {
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), new THREE.MeshBasicMaterial({ color: 0x030304, side: THREE.BackSide })));
  const strip = (w, h, color, x, y, z) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); env.add(m);
  };
  const tint = (k) => new THREE.Color(rgb[0] * k, rgb[1] * k, rgb[2] * k);
  strip(5, 0.35, new THREE.Color(1.8, 1.9, 2.2), -4, 7, 6);  // key strip, top left (a strip, so it reads as a sharp line)
  strip(3, 1.2, new THREE.Color(0.9, 0.95, 1.1), 5, 5, 6);         // big soft key, top left
  strip(0.5, 8, new THREE.Color(4, 4, 4.4), 6, 1, 7);            // thin white strip, right
  strip(10, 0.35, new THREE.Color(2.5, 2.5, 2.7), 0, 3, 9);      // horizontal line glint
  strip(1.2, 14, tint(2.2), -8, 0, -5);                            // coloured rim strips behind
  strip(1.2, 14, tint(2.2), 8, 0, -5);
  strip(14, 0.8, tint(1.2), 0, -7, 4);                           // coloured floor bounce
  strip(4, 6, new THREE.Color(0.25, 0.3, 0.4), -7, -2, 3);       // cool fill
  strip(7, 0.9, new THREE.Color(0.4, 0.42, 0.48), 0.8, -0.6, 9);    // dim panel behind the camera: gives front-facing plates a steel sheen
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(env, 0.02).texture;
  pmrem.dispose();
  return tex;
}

// Fine grain for the metal, so highlights break up a little instead of looking like plastic.
function grainTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 256);
  for (let i = 0; i < 256 * 256; i++) {
    const y = Math.floor(i / 256);
    const v = 150 + (Math.random() - 0.5) * 70 + 25 * Math.sin(y * 0.21 + Math.random()) ;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = clamp(v, 0, 255);
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  // a few scratches
  g.strokeStyle = 'rgba(40,40,40,0.5)';
  for (let k = 0; k < 40; k++) { g.lineWidth = Math.random() * 1.5; g.beginPath(); const x = Math.random() * 256, y = Math.random() * 256; g.moveTo(x, y); g.lineTo(x + (Math.random() - 0.5) * 60, y + (Math.random() - 0.5) * 20); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.08)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// The eye: an angular blade, white-hot at the iris and red at the edge.
function eyeShape(sign) {
  const pts = [[-0.18, -0.012], [-0.08, 0.024], [0.13, 0.05], [0.225, 0.046], [0.12, -0.012], [-0.06, -0.028]];
  const s = new THREE.Shape();
  pts.forEach(([x, y], i) => (i ? s.lineTo(x * sign, y) : s.moveTo(x * sign, y)));
  s.closePath();
  return s;
}
function eyeMaterial(theme) {
  return new THREE.ShaderMaterial({
    uniforms: { uMain: { value: theme.main.clone() }, uHot: { value: theme.hot.clone() }, uIris: { value: new THREE.Vector2() }, uI: { value: 1 }, uPupil: { value: 1 }, uTime: { value: 0 } },
    vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uMain, uHot; uniform vec2 uIris; uniform float uI, uPupil, uTime; varying vec2 vP;
      void main(){
        vec2 q = (vP - uIris) * vec2(0.6, 2.0);
        float d = length(q);
        float mid = exp(-d * d / 0.03);
        float core = exp(-d * d / 0.0018);
        float edge = smoothstep(0.0, 0.5, abs(vP.x) / 0.22);
        float ring = smoothstep(0.006, 0.0, abs(d - 0.042 * uPupil));
        float lines = 0.86 + 0.14 * sin(vP.y * 520.0 - uTime * 6.0);
        vec3 col = uMain * (1.1 + 1.6 * mid) * lines + uHot * (2.2 * core + 0.8 * ring) + vec3(1.0) * smoothstep(0.016 * uPupil, 0.0, d) * 2.5;
        gl_FragColor = vec4(col * uI, 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

// Red rim light + moving holographic scanlines, drawn over the plates.
function shellMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(1, 0.1, 0.05) }, uTime: { value: 0 }, uRim: { value: 1 }, uScan: { value: 0.4 } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vP = position; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uTime, uRim, uScan; varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){
        float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 3.0);
        float d = abs(fract(vP.y * 0.42 - uTime * 0.22) - 0.5);
        float band = smoothstep(0.03, 0.0, d);
        float a = f * uRim * 0.5 + band * 0.22 * uScan;
        gl_FragColor = vec4(uColor * a, a);
      }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthFunc: THREE.LessEqualDepth, side: THREE.DoubleSide,
  });
}

// A drifting cloud of glowing dust round the head's outline (it swells when Ultron talks).
function dustSkin(geo, count = 1400) {
  const src = geo.attributes.position, nrm = geo.attributes.normal;
  const pos = new Float32Array(count * 3), dir = new Float32Array(count * 3), seed = new Float32Array(count);
  let n = 0, guard = 0;
  while (n < count && guard++ < count * 60) {
    const i = Math.floor(Math.random() * src.count);
    if (nrm.getZ(i) > 0.3 || nrm.getZ(i) < -0.6) continue;
    pos.set([src.getX(i), src.getY(i), src.getZ(i)], n * 3);
    dir.set([nrm.getX(i), nrm.getY(i), nrm.getZ(i)], n * 3);
    seed[n] = Math.random();
    n++;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('dir', new THREE.BufferAttribute(dir, 3));
  g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uAmp: { value: 0 }, uThink: { value: 0 }, uColor: { value: new THREE.Color(1, 0.1, 0.05) }, uPx: { value: 1 } },
    vertexShader: `attribute vec3 dir; attribute float seed; uniform float uTime, uAmp, uThink, uPx; varying float vA;
      void main(){
        float t = uTime * (0.25 + seed * 0.35) + seed * 40.0;
        float off = 0.1 + seed * 0.2 + 0.05 * sin(t * 2.0) + uAmp * 0.14 * seed - uThink * 0.06;
        vec3 p = position + dir * off + 0.015 * vec3(sin(t * 1.3), cos(t * 1.7), sin(t * 0.9));
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = (1.0 + 1.8 * fract(seed * 7.13)) * uPx * (5.5 / -mv.z);
        vA = (0.2 + 0.8 * fract(seed * 3.7)) * (0.5 + 0.5 * sin(t * 3.0));
      }`,
    fragmentShader: `uniform vec3 uColor; uniform float uAmp; varying float vA;
      void main(){ vec2 c = gl_PointCoord - 0.5; float d = dot(c, c); if (d > 0.25) discard;
        float a = smoothstep(0.25, 0.0, d) * vA * (0.4 + uAmp * 0.7); gl_FragColor = vec4(uColor * a * 1.5, a); }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  return new THREE.Points(g, m);
}

function pinTo(obj, a, y, lift = 0) {
  const { p, n } = surface(a, y);
  obj.position.copy(p).addScaledVector(n, lift);
  obj.lookAt(obj.position.clone().add(n));
  return { p, n };
}

export function createFace(canvas, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: !!opts.preserve });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(27, 1, 0.1, 50);
  camera.position.set(0, 0.0, 6.6);

  let theme = THEMES[opts.theme] || THEMES.ultron;
  scene.environment = buildEnvironment(renderer, theme.env);

  // lights: only a soft cool key. The coloured rim comes from the reflection studio and the glow shell:
  // point lights behind the head put hot sparkles on the plate edges. (rimL/rimR/under are kept but not added.)
  scene.add(new THREE.AmbientLight(0xffffff, 0.03));
  const key = new THREE.DirectionalLight(0xdfe6ff, 0.22); key.position.set(-2.5, 3.5, 4); scene.add(key);
  const rimL = new THREE.PointLight(theme.main.clone(), 14, 10, 2); rimL.position.set(-2.4, -0.4, -3.4);
  const rimR = new THREE.PointLight(theme.main.clone(), 14, 10, 2); rimR.position.set(2.4, -0.4, -3.4);
  const under = new THREE.PointLight(theme.main.clone(), 3, 5, 2); under.position.set(0, -3.0, 2.2);

  const rig = new THREE.Group();   // floats and turns to follow the cursor
  scene.add(rig);
  const head = new THREE.Group();
  rig.add(head);

  const grain = grainTexture();
  const metal = new THREE.MeshPhysicalMaterial({
    color: 0x7a808b, metalness: 0.9, roughness: 0.27, roughnessMap: grain,
    clearcoat: 0.15, clearcoatRoughness: 0.3, envMapIntensity: 2.0, side: THREE.DoubleSide,
  });

  // --- inner skull: dark, and glowing wherever the plates leave a gap ---
  const skullGeo = skullGeometry();
  const glowU = { value: 1 };
  const skullMat = new THREE.MeshStandardMaterial({ color: 0x020203, metalness: 0.3, roughness: 0.75, envMapIntensity: 0.25, emissive: theme.main.clone(), emissiveIntensity: 1 });
  skullMat.onBeforeCompile = (sh) => {
    sh.uniforms.uGlow = glowU;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float glow; varying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGlow; uniform float uGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vGlow * uGlow;');
  };
  const skull = new THREE.Mesh(skullGeo, skullMat);
  head.add(skull);

  // --- static plates (one mesh) ---
  const plateM = new Mesher();
  for (const [c, o] of STATIC_PLATES) addPlate(plateM, c, o);
  const platesGeo = plateM.geometry();
  const plates = new THREE.Mesh(platesGeo, metal);
  head.add(plates);
  const shell = new THREE.Mesh(platesGeo, shellMaterial());
  head.add(shell);

  // --- brows (tilt when angry) ---
  const brows = [];
  for (const sign of [1, -1]) {
    const corners = sign > 0 ? BROWS : mirror(BROWS);
    const pivotAt = surface(sign * 0.34, 0.29);
    const m = new Mesher(pivotAt.p);
    addPlate(m, corners, { lift: 0.1, thick: 0.18, bevel: 0.02, res: 0.08 });
    const mesh = new THREE.Mesh(m.geometry(), metal);
    mesh.position.copy(pivotAt.p);
    head.add(mesh);
    const shellB = new THREE.Mesh(mesh.geometry, shell.material);
    mesh.add(shellB);
    brows.push({ mesh, sign, axis: pivotAt.n.clone(), base: pivotAt.p.clone() });
  }

  // --- jaw (drops a little as Ultron talks) ---
  const hinge = new V3(0, -0.4, -0.2);
  const jawM = new Mesher(hinge);
  for (const [c, o] of JAW_PLATES) addPlate(jawM, c, o);
  const jaw = new THREE.Mesh(jawM.geometry(), metal);
  jaw.position.copy(hinge);
  head.add(jaw);
  jaw.add(new THREE.Mesh(jaw.geometry, shell.material));

  // --- temple fins, swept back ---
  const finShape = new THREE.Shape();
  [[-0.02, 0.22], [0.3, 0.3], [0.9, 0.42], [0.46, 0.2], [0.2, 0.06], [0.0, 0.05]].forEach(([x, y], i) => (i ? finShape.lineTo(x, y) : finShape.moveTo(x, y)));
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, { depth: 0.014, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 1 });
  const finMetal = metal.clone();
  finMetal.roughness = 0.85; finMetal.roughnessMap = null; finMetal.clearcoat = 0; finMetal.envMapIntensity = 1.6; finMetal.color.set(0x3a3e46);
  for (const sign of [1, -1]) {
    const side = new THREE.Group();
    side.scale.x = sign;
    for (const [y, z, sc] of [[0.12, 0.06, 1], [-0.06, 0.0, 0.78]]) {
      const fin = new THREE.Mesh(finGeo, finMetal);
      fin.position.set(0.8, y, z);
      fin.rotation.set(0, HALF - 0.22, 0.02);
      fin.scale.setScalar(sc);
      side.add(fin);
    }
    head.add(side);
  }

  const glowTex = glowTexture();
  const glow = (scaleX, scaleY, opacity) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: theme.main.clone(), transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }));
    s.scale.set(scaleX, scaleY, 1);
    return s;
  };

  // --- eyes ---
  const eyes = [];
  for (const sign of [-1, 1]) {
    const g = new THREE.Group();
    const at = pinTo(g, sign * 0.3, 0.075, 0.07);
    const mat = eyeMaterial(theme);
    const blade = new THREE.Mesh(new THREE.ShapeGeometry(eyeShape(sign)), mat);
    blade.scale.setScalar(1.3);
    blade.renderOrder = 5;
    g.add(blade);
    head.add(g);
    const halo = glow(0.8, 0.28, 0.5);
    halo.position.copy(at.p).addScaledVector(at.n, 0.12);
    head.add(halo);
    eyes.push({ g, blade, mat, halo, sign });
  }

  // --- mouth: a glowing grille in the gap between the muzzle and the jaw ---
  const emissive = (c) => new THREE.MeshBasicMaterial({ color: c.clone(), toneMapped: false });
  const bars = [];
  const BAR_N = 11;
  for (let i = 0; i < BAR_N; i++) {
    const a = (i - (BAR_N - 1) / 2) * 0.042;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.09, 0.01), emissive(theme.main.clone().multiplyScalar(2.0)));
    const holder = new THREE.Group();
    pinTo(holder, a, -0.648, 0.012);
    holder.add(bar);
    head.add(holder);
    bars.push({ bar, weight: 1 - Math.abs(i - (BAR_N - 1) / 2) / ((BAR_N - 1) / 2) * 0.7, phase: i * 1.7 });
  }
  const mouthGlow = glow(0.8, 0.26, 0.3);
  { const { p, n } = surface(0, -0.65); mouthGlow.position.copy(p).addScaledVector(n, 0.12); }
  head.add(mouthGlow);

  // --- forehead core: a small diamond set into the crest ---
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.04, 0), emissive(theme.hot.clone().multiplyScalar(1.8)));
  gem.scale.set(0.6, 1.5, 0.35);
  pinTo(gem, 0, 0.5, 0.075);
  head.add(gem);
  const gemGlow = glow(0.3, 0.3, 0.45);
  gemGlow.position.copy(gem.position).add(new V3(0, 0, 0.05));
  head.add(gemGlow);

  // --- cheek vents: three short glowing slots on each cheek plate ---
  const ventMat = emissive(theme.main.clone().multiplyScalar(1.6));
  for (const sign of [-1, 1]) for (let i = 0; i < 3; i++) {
    const v = new THREE.Mesh(new THREE.PlaneGeometry(0.1 - i * 0.015, 0.011), ventMat);
    pinTo(v, sign * (0.3 + i * 0.012), -0.22 - i * 0.05, 0.05);
    v.rotateZ(sign * -0.22);
    head.add(v);
  }


  const dust = dustSkin(skullGeo);
  head.add(dust);

  // scale the head only after everything is pinned (pinTo aims parts in world space)
  head.scale.setScalar(0.92);
  head.position.y = 0.02;

  // --- halo behind the head ---
  const haloGroup = new THREE.Group();
  haloGroup.position.z = -1.0;
  rig.add(haloGroup);
  const additive = (c, o) => new THREE.MeshBasicMaterial({ color: c.clone(), transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const ring1 = new THREE.Mesh(new THREE.TorusGeometry(1.52, 0.005, 6, 240), additive(theme.main, 0.75));
  haloGroup.add(ring1);
  const arcs = new THREE.Group();
  for (let i = 0; i < 18; i++) {
    const a = new THREE.Mesh(new THREE.TorusGeometry(1.64, 0.011, 4, 24, (Math.PI * 2) / 18 * 0.62), additive(theme.main, 0.55));
    a.rotation.z = (i / 18) * Math.PI * 2;
    arcs.add(a);
  }
  haloGroup.add(arcs);
  const ticks = new THREE.Group();
  for (let i = 0; i < 96; i++) {
    const long = i % 8 === 0;
    const t = new THREE.Mesh(new THREE.PlaneGeometry(0.006, long ? 0.11 : 0.045), additive(theme.main, long ? 0.8 : 0.4));
    const ang = (i / 96) * Math.PI * 2;
    t.position.set(Math.cos(ang) * 1.78, Math.sin(ang) * 1.78, 0);
    t.rotation.z = ang - Math.PI / 2;
    ticks.add(t);
  }
  haloGroup.add(ticks);
  const ripples = [0, 1, 2].map((i) => {
    const r = new THREE.Mesh(new THREE.TorusGeometry(1.46, 0.008, 6, 180), additive(theme.main, 0));
    r.userData.phase = i / 3;
    haloGroup.add(r);
    return r;
  });
  const sweep = new THREE.Mesh(new THREE.TorusGeometry(1.64, 0.011, 6, 60, Math.PI * 0.4), additive(theme.hot, 0));
  haloGroup.add(sweep);
  const backGlow = glow(4.4, 4.4, 0.14);
  backGlow.material.depthTest = true;
  backGlow.position.z = -1.5;
  rig.add(backGlow);

  // --- drifting particles ---
  const P = 320;
  const pPos = new Float32Array(P * 3);
  for (let i = 0; i < P; i++) {
    const r = 1.75 + Math.random() * 0.55;
    const a = Math.random() * Math.PI * 2;
    const h = (Math.random() - 0.5) * 2.6;
    pPos[i * 3] = Math.cos(a) * r; pPos[i * 3 + 1] = h; pPos[i * 3 + 2] = Math.sin(a) * r * 0.5 - 0.6;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({ color: theme.main.clone(), size: 0.022, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, map: glowTex });
  const particles = new THREE.Points(pGeo, pMat);
  rig.add(particles);

  // --- animation state ---
  const target = { state: 'idle', angry: 0, amp: 0, gx: 0, gy: 0 };
  const cur = { angry: 0, amp: 0, gx: 0, gy: 0, ex: 0, ey: 0, open: 1, listen: 0, think: 0, speak: 0, ring: 0, jaw: 0 };
  let blinkAt = performance.now() + 2500, blinkT = -1;
  let scanT = 0;
  let flick = 1, flickUntil = 0;

  function applyTheme(name) {
    theme = THEMES[name] || THEMES.ultron;
    scene.environment?.dispose?.();
    scene.environment = buildEnvironment(renderer, theme.env);
  }

  function resize() {
    const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  const ro = new ResizeObserver(resize); ro.observe(canvas);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.55, 0.38, 0.82);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  composer.addPass(new ShaderPass(AlphaFromGlow));
  const fitComposer = () => {
    const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
  };
  fitComposer();
  const ro2 = new ResizeObserver(fitComposer); ro2.observe(canvas);

  const tmpColor = new THREE.Color();
  const hotColor = new THREE.Color();
  const q = new THREE.Quaternion();
  let last = performance.now();
  let raf = 0;

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const t = now / 1000;
    const k = 1 - Math.pow(0.0015, dt);       // smoothing
    const kf = 1 - Math.pow(0.00001, dt);     // fast smoothing (mouth)

    cur.angry = lerp(cur.angry, target.angry, k * 0.8);
    cur.amp = lerp(cur.amp, target.amp, kf);
    cur.gx = lerp(cur.gx, target.gx, k);
    cur.gy = lerp(cur.gy, target.gy, k);
    cur.ex = lerp(cur.ex, target.gx, 1 - Math.pow(0.00005, dt)); // eyes lead, the head follows
    cur.ey = lerp(cur.ey, target.gy, 1 - Math.pow(0.00005, dt));
    cur.listen = lerp(cur.listen, target.state === 'listening' ? 1 : 0, k);
    cur.think = lerp(cur.think, target.state === 'thinking' ? 1 : 0, k);
    cur.speak = lerp(cur.speak, target.state === 'speaking' ? 1 : 0, k);

    // blink
    if (blinkT < 0 && now > blinkAt && target.state !== 'speaking') { blinkT = 0; }
    let blink = 1;
    if (blinkT >= 0) {
      blinkT += dt;
      blink = blinkT < 0.06 ? 1 - blinkT / 0.06 : Math.min(1, (blinkT - 0.06) / 0.1);
      if (blinkT > 0.16) { blinkT = -1; blinkAt = now + 2600 + Math.random() * 4200; blink = 1; }
    }
    const openTarget = (1 + 0.15 * cur.listen) * (1 - 0.42 * cur.angry);
    cur.open = lerp(cur.open, openTarget, k);

    // a faint electrical flicker, with the odd deeper dip
    if (now > flickUntil) { flick = Math.random() < 0.012 ? 0.55 + Math.random() * 0.2 : 1; flickUntil = now + (flick < 1 ? 50 : 120); }
    const flicker = flick * (0.96 + 0.04 * Math.sin(t * 47) * Math.sin(t * 13));

    // colours
    const base = tmpColor.copy(theme.main).lerp(theme.angry, cur.angry);
    const breathe = 0.82 + 0.18 * Math.sin(t * 1.6);
    const energy = breathe + cur.amp * 1.4 + cur.listen * 0.35 + cur.angry * 0.6;

    // rig: float, follow the cursor, menacing tilt when angry
    const jitter = cur.angry * 0.006;
    rig.position.y = Math.sin(t * 0.9) * 0.03;
    head.rotation.y = cur.gx * 0.42 + Math.sin(t * 0.37) * 0.02 + (Math.random() - 0.5) * jitter;
    head.rotation.x = cur.gy * 0.26 + cur.angry * 0.06 + Math.sin(t * 0.5) * 0.012 + (Math.random() - 0.5) * jitter;
    head.rotation.z = Math.sin(t * 0.31) * 0.015;

    // eyes
    scanT += dt * (0.6 + cur.think * 4);
    const scan = cur.think * Math.sin(scanT * 2.2) * 0.9;
    hotColor.copy(theme.hot).lerp(new THREE.Color(1, 0.85, 0.75), cur.angry * 0.4);
    for (const e of eyes) {
      e.g.scale.set(1 + 0.04 * cur.listen, Math.max(0.06, cur.open * blink), 1);
      e.blade.rotation.z = -0.1 * cur.angry * e.sign;
      e.mat.uniforms.uMain.value.copy(base);
      e.mat.uniforms.uHot.value.copy(hotColor);
      e.mat.uniforms.uIris.value.set(clamp(cur.ex + scan, -1, 1) * 0.085 + e.sign * 0.015, clamp(-cur.ey, -1, 1) * 0.014 + 0.012);
      e.mat.uniforms.uPupil.value = 1 + 0.25 * cur.listen - 0.15 * cur.angry + 0.1 * cur.amp;
      e.mat.uniforms.uI.value = (0.95 + 0.15 * energy + 0.3 * cur.angry) * flicker;
      e.mat.uniforms.uTime.value = t;
      e.halo.material.color.copy(base);
      e.halo.scale.set(0.8 + 0.15 * cur.angry, 0.28 * (1 - 0.35 * cur.angry), 1);
      e.halo.material.opacity = clamp(0.2 + energy * 0.1 + cur.angry * 0.1, 0, 1) * blink * flicker;
    }

    // brows: the inner ends dip and the plates drop when angry
    for (const b of brows) {
      q.setFromAxisAngle(b.axis, (0.06 + 0.16 * cur.angry - 0.05 * cur.listen) * b.sign);
      b.mesh.quaternion.copy(q);
      b.mesh.position.copy(b.base);
      b.mesh.position.y += -0.015 * cur.angry + 0.02 * cur.listen;
    }

    // jaw + grille
    const jawTarget = cur.amp * 0.11 * (0.75 + 0.25 * Math.sin(t * 17)) + cur.speak * 0.01;
    cur.jaw = lerp(cur.jaw, jawTarget, kf);
    jaw.rotation.x = cur.jaw;
    for (const b of bars) {
      const wobble = 0.55 + 0.45 * Math.sin(t * 23 + b.phase) * Math.sin(t * 9.3 + b.phase * 0.6);
      const h = 0.25 + cur.amp * 1.4 * b.weight * wobble + cur.think * 0.15 * (0.5 + 0.5 * Math.sin(t * 6 + b.phase));
      b.bar.scale.y = lerp(b.bar.scale.y, h, kf);
      b.bar.material.color.copy(base).multiplyScalar(0.8 + energy * 0.9);
    }
    mouthGlow.material.color.copy(base);
    mouthGlow.material.opacity = 0.1 + cur.amp * 0.7;

    // core, vents, seams
    gem.rotation.y = t * 0.8;
    gem.material.color.copy(theme.hot).lerp(base, 0.4).multiplyScalar(1.1 + energy);
    gemGlow.material.color.copy(base);
    gemGlow.material.opacity = 0.25 + energy * 0.2;
    ventMat.color.copy(base).multiplyScalar(0.6 + energy * 0.6 + cur.amp * 0.8);
    skullMat.emissive.copy(base);
    glowU.value = (0.24 + 0.12 * breathe + cur.amp * 0.6 + cur.angry * (0.45 + 0.35 * Math.sin(t * 7)) + cur.listen * 0.12) * flicker;
    rimL.color.copy(base); rimR.color.copy(base); under.color.copy(base);
    rimL.intensity = rimR.intensity = 7 + energy * 2 - cur.angry * 2;
    under.intensity = 0.0;

    // halo
    const spin = 0.12 + cur.think * 2.2 + cur.listen * 0.4 + cur.angry * 0.5;
    cur.ring += dt * spin;
    arcs.rotation.z = cur.ring;
    ticks.rotation.z = -cur.ring * 0.45;
    ring1.scale.setScalar(1 + cur.amp * 0.05 + 0.01 * Math.sin(t * 2));
    const haloOp = 0.3 + 0.2 * breathe + cur.listen * 0.4 + cur.amp * 0.35;
    ring1.material.color.copy(base); ring1.material.opacity = clamp(haloOp, 0, 1);
    arcs.children.forEach((a, i) => { a.material.color.copy(base); a.material.opacity = clamp(haloOp * (0.55 + 0.45 * Math.sin(t * 3 + i)), 0, 1) * (0.6 + cur.think * 0.4); });
    ticks.children.forEach((m) => m.material.color.copy(base));
    for (const r of ripples) {
      const ph = (t * 0.7 + r.userData.phase) % 1;
      r.scale.setScalar(1 + ph * 0.45);
      r.material.color.copy(base);
      r.material.opacity = cur.listen * (1 - ph) * 0.9;
    }
    sweep.rotation.z = -t * 3.2;
    sweep.material.color.copy(theme.hot).lerp(base, 0.65);
    sweep.material.opacity = cur.think * 0.8;
    backGlow.material.color.copy(base);
    backGlow.material.opacity = 0.09 + 0.05 * breathe + cur.amp * 0.1 + cur.angry * 0.08;

    // particles drift (and pull in while thinking)
    particles.rotation.y = t * 0.05;
    particles.scale.setScalar(1 - cur.think * 0.08 + Math.sin(t * 0.7) * 0.01);
    pMat.color.copy(base);
    pMat.opacity = 0.3 + cur.amp * 0.4 + cur.think * 0.25;

    // rim light, scanlines, dust
    shell.material.uniforms.uTime.value = t;
    shell.material.uniforms.uColor.value.copy(base);
    shell.material.uniforms.uRim.value = 0.35 + 0.15 * breathe + cur.amp * 0.2 + cur.angry * 0.05 + cur.listen * 0.25;
    shell.material.uniforms.uScan.value = 0.2 + cur.think * 1.2 + cur.listen * 0.4;
    dust.material.uniforms.uTime.value = t;
    dust.material.uniforms.uAmp.value = cur.amp + cur.listen * 0.3;
    dust.material.uniforms.uThink.value = cur.think;
    dust.material.uniforms.uColor.value.copy(base);
    dust.material.uniforms.uPx.value = renderer.getPixelRatio();
    bloom.strength = 0.5 + cur.amp * 0.3 + cur.angry * 0.15;

    composer.render();
  }
  raf = requestAnimationFrame(frame);

  return {
    setState(s) { target.state = s; },
    setMood(m) { target.angry = m === 'angry' ? 1 : 0; },
    setAmplitude(a) { target.amp = clamp(a, 0, 1); },
    setGaze(nx, ny) { target.gx = clamp(nx, -1, 1); target.gy = clamp(ny, -1, 1); },
    setTheme(name) { if (THEMES[name] && THEMES[name] !== theme) applyTheme(name); },
    get state() { return { ...target }; },
    renderOnce() { frame(performance.now()); },
    get triangles() { return renderer.info.render.triangles; },
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); ro2.disconnect(); renderer.dispose(); },
  };
}
