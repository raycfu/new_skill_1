import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyzeImageData, computeFit, createFace, loadFaceImage, TUNABLES, DEFAULT_IMAGE_URL } from '../renderer/face_image.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// a synthetic robot head: black background, a chrome oval with a dark faceplate,
// red seams and two bright white eyes
function makeHead(w, h, { eyes = true, alpha = false } = {}) {
  const data = new Uint8ClampedArray(w * h * 4);
  const set = (x, y, r, g, b, a = 255) => { const i = (y * w + x) * 4; data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    set(x, y, 0, 0, 0, alpha ? 0 : 255);
    const u = (x / w - 0.5) / 0.3, v = (y / h - 0.5) / 0.4;
    const d = u * u + v * v;
    if (d < 1) {
      if (d > 0.85) set(x, y, 200, 200, 205);                    // bright chrome rim
      else if (d < 0.35) set(x, y, 6, 4, 4);                     // dark faceplate (must stay solid)
      else set(x, y, 120, 118, 122);
      if (Math.abs(x / w - 0.5) < 0.006 && y / h > 0.55) set(x, y, 255, 40, 20);   // a red seam
      if (eyes) for (const ex of [0.42, 0.58]) {
        if (Math.abs(x / w - ex) < 0.045 && Math.abs(y / h - 0.44) < 0.012) set(x, y, 255, 245, 240);
      }
    }
  }
  return { data, width: w, height: h };
}

test('finds the head box, both eyes and the glow colour', () => {
  const info = analyzeImageData(makeHead(256, 256));
  assert.ok(info.headFound);
  const [x0, y0, x1, y1] = info.head;
  assert.ok(Math.abs(x0 - 0.2) < 0.03 && Math.abs(x1 - 0.8) < 0.03, `head x ${x0}..${x1}`);
  assert.ok(Math.abs(y0 - 0.1) < 0.03 && Math.abs(y1 - 0.9) < 0.03, `head y ${y0}..${y1}`);
  assert.ok(info.eyesFound, 'eyes should be detected');
  assert.ok(Math.abs(info.eyeL[0] - 0.42) < 0.03 && Math.abs(info.eyeR[0] - 0.58) < 0.03);
  assert.ok(Math.abs(info.eyeL[1] - 0.44) < 0.03);
  assert.ok(info.eyes[0] < 0.4 && info.eyes[2] > 0.6 && info.eyes[1] < 0.44 && info.eyes[3] > 0.44);
  assert.ok(info.glow[0] === 1 && info.glow[1] < 0.3 && info.glow[2] < 0.3, `glow ${info.glow}`);
  assert.equal(info.hasAlpha, false);
});

test('the dark faceplate inside the head counts as solid, the background does not', () => {
  const info = analyzeImageData(makeHead(256, 256));
  const at = (x, y) => info.solid[Math.round(y * info.height) * info.width + Math.round(x * info.width)];
  assert.equal(at(0.5, 0.5), 255);   // dark centre of the face
  assert.equal(at(0.05, 0.05), 0);   // background corner
  assert.equal(at(0.9, 0.5), 0);     // beside the head
});

test('falls back to the default eye rectangle when there are no eyes', () => {
  const info = analyzeImageData(makeHead(256, 256, { eyes: false }));
  assert.equal(info.eyesFound, false);
  assert.deepEqual(info.eyes, TUNABLES.eyeRect);
});

test('uses the alpha channel of a transparent PNG', () => {
  const info = analyzeImageData(makeHead(200, 300, { alpha: true }));
  assert.equal(info.hasAlpha, true);
  assert.ok(info.headFound);
});

test('fits any image size, keeping its aspect ratio', () => {
  const info = analyzeImageData(makeHead(256, 256));
  const fit = computeFit(info, 2048, 2048, 1);
  // the head's height spans headFit of the canvas (canvas units: 2 = full height)
  const headH = info.head[3] - info.head[1];
  assert.ok(Math.abs(headH / fit.dv - 2 * TUNABLES.headFit) < 1e-6);
  // a wide image in 'image' mode: the whole image fits and pixels stay square
  const wide = computeFit({ headFound: false }, 3000, 1500, 1, { fitMode: 'image' });
  assert.ok(Math.abs(wide.du - wide.dv / 2) < 1e-9);
  assert.ok(1 / wide.du <= 2 * TUNABLES.imageFit + 1e-9, 'image width fits inside the canvas');
});

test('has the same API as the shader face', () => {
  assert.equal(typeof createFace, 'function');
  assert.equal(typeof loadFaceImage, 'function');
  const src = fs.readFileSync(here('../renderer/face_image.mjs'), 'utf8');
  for (const k of ['setState(', 'setMood(', 'setAmplitude(', 'setGaze(', 'setTheme(', 'get state()', 'renderOnce(', 'dispose(']) assert.ok(src.includes(k), k);
  assert.ok(DEFAULT_IMAGE_URL.endsWith('/assets/ultron-face.png'));
});

test('the face image asset is a real PNG, and app.mjs falls back to the shader face', () => {
  const png = fs.readFileSync(here('../assets/ultron-face.png'));
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  assert.ok(w >= 512 && h >= 512, `image is ${w}x${h}`);
  const app = fs.readFileSync(here('../renderer/app.mjs'), 'utf8');
  assert.match(app, /from '\.\/face_image\.mjs'/);
  assert.match(app, /from '\.\/face_sdf\.mjs'/);
  assert.match(app, /createShaderFace\(canvas, faceOpts\)/);
});
