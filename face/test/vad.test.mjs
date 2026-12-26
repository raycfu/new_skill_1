import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceDetector, encodeWav, FRAME, RATE } from '../renderer/vad.mjs';
import { gaze, loudness } from '../renderer/gaze.mjs';

const silence = () => new Float32Array(FRAME).map(() => (Math.random() - 0.5) * 0.002);
const voice = (t0) => new Float32Array(FRAME).map((_, i) => 0.3 * Math.sin((t0 + i) * 0.12));

test('cuts one burst of speech out of the mic stream', () => {
  const vad = new VoiceDetector();
  let starts = 0; vad.onStart = () => starts++;
  const bursts = [];
  for (let i = 0; i < 30; i++) { const b = vad.push(silence()); if (b) bursts.push(b); }
  for (let i = 0; i < 40; i++) { const b = vad.push(voice(i * FRAME)); if (b) bursts.push(b); }   // ~1.3 s of talking
  for (let i = 0; i < 40; i++) { const b = vad.push(silence()); if (b) bursts.push(b); }
  assert.equal(starts, 1);
  assert.equal(bursts.length, 1);
  const secs = bursts[0].length / RATE;
  assert.ok(secs > 1.3 && secs < 2.6, `burst was ${secs}s`);
});

test('ignores a short click', () => {
  const vad = new VoiceDetector();
  const out = [];
  for (let i = 0; i < 20; i++) vad.push(silence());
  for (let i = 0; i < 4; i++) out.push(vad.push(voice(i)));
  for (let i = 0; i < 40; i++) out.push(vad.push(silence()));
  assert.equal(out.filter(Boolean).length, 0);
});

test('wav header is 16-bit mono 16 kHz', () => {
  const buf = encodeWav(new Float32Array(1600), 16000);
  const v = new DataView(buf);
  assert.equal(String.fromCharCode(...new Uint8Array(buf, 0, 4)), 'RIFF');
  assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint32(24, true), 16000);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(buf.byteLength, 44 + 3200);
});

test('eyes follow the cursor smoothly and stay in range', () => {
  assert.deepEqual(gaze(0, 0), { nx: 0, ny: 0 });
  const far = gaze(5000, -5000);
  assert.ok(far.nx > 0.99 && far.ny < -0.99);
  const near = gaze(100, 0);
  assert.ok(near.nx > 0.1 && near.nx < 0.3);
  assert.equal(loudness(0), 0);
  assert.equal(loudness(1), 1);
});
