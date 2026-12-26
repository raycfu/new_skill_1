// Voice activity detection: cuts the microphone stream into "bursts" of speech.
// Pure JavaScript, no network. Each burst goes to the local Ultron server,
// which turns it into text on this computer.

export const RATE = 16000;
export const FRAME = 512; // 32 ms at 16 kHz

export function rms(frame) {
  let s = 0;
  for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
  return Math.sqrt(s / Math.max(1, frame.length));
}

export class VoiceDetector {
  constructor({ startFrames = 3, endMs = 750, maxMs = 15000, minMs = 350, preRollMs = 320, minLevel = 0.012, ratio = 3.0 } = {}) {
    this.startFrames = startFrames;
    this.endFrames = Math.ceil(endMs / 32);
    this.maxFrames = Math.ceil(maxMs / 32);
    this.minFrames = Math.ceil(minMs / 32);
    this.preFrames = Math.ceil(preRollMs / 32);
    this.minLevel = minLevel;
    this.ratio = ratio;
    this.noise = 0.004;
    this.reset();
  }

  reset() {
    this.pre = [];
    this.buf = [];
    this.loud = 0;
    this.quiet = 0;
    this.talking = false;
    this.voiced = 0;
  }

  threshold() { return Math.max(this.minLevel, this.noise * this.ratio); }

  /** Feed one frame. Returns a Float32Array when a burst of speech has ended, else null. */
  push(frame) {
    const level = rms(frame);
    const speech = level > this.threshold();
    if (!this.talking) {
      // track the background noise only while nobody is talking
      this.noise = speech ? this.noise : this.noise * 0.95 + level * 0.05;
      this.pre.push(frame);
      if (this.pre.length > this.preFrames) this.pre.shift();
      this.loud = speech ? this.loud + 1 : 0;
      if (this.loud >= this.startFrames) {
        this.talking = true;
        this.buf = this.pre.slice();
        this.pre = [];
        this.quiet = 0;
        this.voiced = this.loud;
        this.onStart?.();
      }
      return null;
    }
    this.buf.push(frame);
    this.quiet = speech ? 0 : this.quiet + 1;
    if (speech) this.voiced++;
    if (this.quiet >= this.endFrames || this.buf.length >= this.maxFrames) {
      const frames = this.buf;
      const voiced = this.voiced;
      this.reset();
      if (voiced < this.minFrames) return null; // a click or a cough, not words
      return concat(frames);
    }
    return null;
  }
}

export function concat(frames) {
  const n = frames.reduce((a, f) => a + f.length, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const f of frames) { out.set(f, o); o += f.length; }
  return out;
}

/** 16-bit mono WAV, which is what the Ultron server expects. */
export function encodeWav(samples, rate = RATE) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}
