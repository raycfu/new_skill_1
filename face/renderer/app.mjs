// Wires the face to Ultron's local server: microphone -> /api/hear, replies -> voice + face.
import { createFace as createShaderFace } from './face_sdf.mjs';
import { createFace as createImageFace, loadFaceImage } from './face_image.mjs';
import { VoiceDetector, encodeWav, rms, RATE } from './vad.mjs';
import { gaze, loudness } from './gaze.mjs';
import { renderCard, setCardAnchor } from './card.mjs';

const bridge = window.ultron || null; // set by preload.js inside the Electron app
const params = new URLSearchParams(location.search);
const shotMode = params.has('screenshot');
const $ = (id) => document.getElementById(id);

// Size: 'mini' and 'small' are the round face with a caption card next to it;
// 'large' is the original big face with its own captions and buttons.
let size = ['mini', 'small', 'large'].includes(params.get('size')) ? params.get('size') : 'large';
const compact = () => size !== 'large';
const preview = params.has('preview'); // screenshot tool: the mini face + its card on a fake desktop
// the head fills more of the circle when the face is small
const HEAD_FIT = { mini: 0.84, small: 0.84, large: 0.80 };
// mini/small show only the head: no glow, HUD ring, embers or vignette behind it
const LOOK = (sz) => sz === 'large'
  ? { headFit: HEAD_FIT.large, hud: true, embers: true, backGlow: 1.0, vignette: 0.10 }
  : { headFit: HEAD_FIT[sz], hud: false, embers: false, backGlow: 0, vignette: 0 };
function applySizeClass() {
  document.body.classList.remove('size-mini', 'size-small', 'size-large');
  document.body.classList.add(`size-${size}`);
  document.body.classList.toggle('compact', compact());
}
applySizeClass();
document.body.classList.toggle('preview', preview);

// The face: the HD image (assets/ultron-face.png) brought to life when it's there,
// the raymarched shader face when it isn't (or if the image renderer can't start).
const faceOpts = { preserve: shotMode, theme: params.get('theme') || 'ultron', maxScale: 3, tunables: LOOK(size) };
async function makeFace(canvas) {
  if (params.get('face') !== 'shader') {
    try { return createImageFace(canvas, { ...faceOpts, image: await loadFaceImage() }); }
    catch (e) { console.warn('Using the shader face:', String(e && e.message || e)); }
  }
  return createShaderFace(canvas, faceOpts);
}
const rawFace = await makeFace($('face'));
const STATE_LABEL = { idle: '', listening: 'LISTENING', thinking: 'THINKING', speaking: 'SPEAKING' };
// Every state change also updates the label under the face, so you can always see what Ultron is doing.
const face = Object.assign(Object.create(rawFace), {
  setState(s) { rawFace.setState(s); const chip = $('state-chip'); chip.textContent = STATE_LABEL[s] || ''; chip.className = s; faceState = s; updateCard(); },
  setMood(m) { rawFace.setMood(m); document.body.classList.toggle('angry', m === 'angry'); updateCard(); },
  setTheme(t) { rawFace.setTheme(t); updateCard(); },
});
window.__ultronFace = face; // used by the screenshot tool

let cfg = { base: 'http://127.0.0.1:8765', token: '' };
let followUntil = 0;       // while now < followUntil, no wake word is needed
let speaking = false;
let micMuted = false;
let pendingApproval = null;
let moodTimer = 0;
let captionTimer = 0;
let faceState = 'idle';
let brainNow = '';
const cap = { open: false, text: '', you: '' };

// ---------- the caption card (mini / small) ----------
// Open while Ultron listens, thinks, talks or waits for a yes, and while a caption is up
// (captions close about 6 seconds after a reply ends). The card lives in its own window.
let cardQueued = false;
function cardModel() {
  const busyNow = faceState !== 'idle';
  return {
    open: !!(pendingApproval || busyNow || cap.open),
    state: faceState, text: cap.open ? cap.text : '', you: cap.open ? cap.you : '',
    brain: brainNow, approval: pendingApproval ? { summary: pendingApproval.summary } : null,
    angry: document.body.classList.contains('angry'), theme: document.body.classList.contains('jarvis') ? 'jarvis' : 'ultron',
  };
}
function updateCard() {
  if (cardQueued) return;
  cardQueued = true;
  queueMicrotask(() => {
    cardQueued = false;
    if (!compact()) return;
    const m = cardModel();
    document.body.classList.toggle('expanded', m.open);
    if (preview) { if (!previewModel) renderCard(m); }
    else bridge?.card(m);
  });
}
let previewModel = null; // set by the screenshot tool
window.__ultronPreviewCard = (m) => { previewModel = m; setCardAnchor({ side: 'left', v: 'bottom', disc: $('stage').offsetHeight }); renderCard(m); document.body.classList.toggle('expanded', !!m.open); };

// ---------- server ----------
async function api(path, { method = 'POST', body, raw } = {}) {
  const headers = { 'X-Ultron-Token': cfg.token };
  if (body && !raw) headers['Content-Type'] = 'application/json';
  const res = await fetch(cfg.base + path, { method, headers, body: raw ? body : body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res;
}

function setBrain(brain) {
  const el = $('status');
  const label = { cloud: 'FAST BRAIN · CLOUD', local: 'PRIVATE BRAIN · ON THIS MAC', instant: 'INSTANT · NO AI', none: 'OFFLINE' }[brain] || brain.toUpperCase();
  $('brain-label').textContent = label;
  el.classList.toggle('local', brain === 'local');
  if (brain !== brainNow) { brainNow = brain; updateCard(); }
}

function caption(text, you = '') {
  const c = $('caption');
  c.innerHTML = '';
  if (you) { const y = document.createElement('span'); y.className = 'you'; y.textContent = `you: ${you}`; c.appendChild(y); }
  c.appendChild(document.createTextNode(text));
  c.classList.remove('hidden');
  clearTimeout(captionTimer);
  Object.assign(cap, { open: true, text, you });
  updateCard();
}
function hideCaption() { $('caption').classList.add('hidden'); cap.open = false; updateCard(); }
function hideCaptionSoon(ms = 6000) { clearTimeout(captionTimer); captionTimer = setTimeout(hideCaption, ms); }

function showApproval(a) {
  pendingApproval = a;
  $('approval').classList.toggle('hidden', !a);
  if (a) $('approval-text').textContent = `Ultron wants to ${a.summary}.`;
  updateCard();
}

// ---------- voice out (with the amplitude driving the face) ----------
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
const analyser = audioCtx.createAnalyser();
analyser.fftSize = 1024;
analyser.connect(audioCtx.destination);
const levelBuf = new Float32Array(analyser.fftSize);

function pumpLevel() {
  if (speaking) {
    analyser.getFloatTimeDomainData(levelBuf);
    face.setAmplitude(loudness(rms(levelBuf)));
  }
  requestAnimationFrame(pumpLevel);
}
pumpLevel();

async function play(url) {
  if (!url) return;
  const res = await api(url, { method: 'GET' });
  const buf = await audioCtx.decodeAudioData(await res.arrayBuffer());
  await audioCtx.resume();
  return new Promise((resolve) => {
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(analyser);
    speaking = true;
    face.setState('speaking');
    src.onended = () => { speaking = false; face.setAmplitude(0); setTimeout(resolve, 250); };
    src.start();
  });
}

function chime() {
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(520, audioCtx.currentTime);
  o.frequency.exponentialRampToValueAtTime(880, audioCtx.currentTime + 0.12);
  g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.12, audioCtx.currentTime + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.25);
  o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.3);
}

async function showReply(r, you = '') {
  if (!r || r.ignored) { if (!speaking) face.setState('idle'); return; }
  if (r.wake_only) { listenFor(7000); chime(); return; }
  if (r.face) { face.setTheme(r.face); document.body.classList.toggle('jarvis', r.face === 'jarvis'); }
  setBrain(r.brain);
  face.setMood(r.mood === 'angry' ? 'angry' : 'calm');
  caption(r.text, you || r.transcript || '');
  showApproval(r.approval || null);
  try { await play(r.audio_url); } catch (e) { console.warn('audio', e); }
  face.setState('idle');
  hideCaptionSoon(r.approval ? 60000 : compact() ? 10000 : 7000);
  clearTimeout(moodTimer);
  moodTimer = setTimeout(() => face.setMood('calm'), r.mood === 'angry' ? 5000 : 0);
  if (r.expect_followup) listenFor(10000);
}

function listenFor(ms) { followUntil = Date.now() + ms; face.setState('listening'); setTimeout(() => { if (Date.now() >= followUntil && !speaking) face.setState('idle'); }, ms + 50); }

async function ask(text) {
  face.setState('thinking');
  try { await showReply(await (await api('/api/ask', { body: { text } })).json(), text); }
  catch (e) { caption('I can\'t reach my server. Is "ultron serve" running?'); face.setState('idle'); }
}
async function brief() {
  face.setState('thinking');
  caption('Morning brief...');
  try { await showReply(await (await api('/api/brief')).json()); }
  catch (e) { caption('I can\'t reach my server.'); face.setState('idle'); }
}

// ---------- voice in (all local) ----------
const vad = new VoiceDetector();
vad.onStart = () => { if (Date.now() < followUntil) face.setState('listening'); };

async function startMic() {
  try {
    const ctx = new AudioContext({ sampleRate: RATE });
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await ctx.audioWorklet.addModule('renderer/mic-worklet.js');
    const node = new AudioWorkletNode(ctx, 'mic-frames');
    ctx.createMediaStreamSource(stream).connect(node);
    node.port.onmessage = (ev) => {
      if (speaking || micMuted) { vad.reset(); return; }
      const burst = vad.push(ev.data);
      if (burst) sendBurst(burst);
    };
    $('mic-label').textContent = '· SAY "ULTRON"';
  } catch (e) {
    $('mic-label').textContent = '· NO MIC';
    console.warn('mic', e);
  }
}

let busy = false;
async function sendBurst(samples) {
  if (busy) return;
  busy = true;
  const followup = Date.now() < followUntil;
  try {
    const res = await api(`/api/hear?followup=${followup}`, { body: encodeWav(samples), raw: true });
    const r = await res.json();
    if (!r.ignored && !r.wake_only) face.setState('thinking');
    await showReply(r);
  } catch (e) { console.warn('hear', e); }
  finally { busy = false; }
}

// ---------- buttons ----------
$('brief').onclick = brief;
$('good').onclick = () => api('/api/feedback', { body: { verdict: 'good' } }).then(() => caption('Noted. That one was good.')).then(() => hideCaptionSoon(2500)).catch(() => {});
$('wrong').onclick = () => api('/api/feedback', { body: { verdict: 'wrong' } }).then(() => caption('Logged as wrong. Tell me why and I\'ll remember.')).then(() => listenFor(8000)).catch(() => {});
async function decide(decision) {
  if (!pendingApproval) return;
  const a = pendingApproval; showApproval(null);
  try { await showReply(await (await api(`/api/approval/${a.id}`, { body: { decision } })).json()); }
  catch (e) { caption('I can\'t reach my server.'); hideCaptionSoon(); }
}
$('approve-yes').onclick = () => decide('yes');
$('approve-no').onclick = () => decide('no');

// drag the window by the face; a click without dragging = push to talk
let down = null;
$('stage').addEventListener('mousedown', (e) => { if (e.button === 0) down = { x: e.screenX, y: e.screenY, moved: false }; });
window.addEventListener('mousemove', (e) => {
  if (!bridge && !shotMode) { const r = $('stage').getBoundingClientRect(); const g = gaze(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2), 260); face.setGaze(g.nx, g.ny); }
  if (!down) return;
  const dx = e.screenX - down.x, dy = e.screenY - down.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) down.moved = true;
  if (down.moved && bridge) { bridge.drag(dx, dy); down.x = e.screenX; down.y = e.screenY; }
});
window.addEventListener('mouseup', () => {
  if (down && !down.moved) { audioCtx.resume(); listenFor(8000); chime(); if (compact()) { cap.open = false; updateCard(); } else { caption('Listening...'); hideCaptionSoon(8000); } }
  down = null;
});
window.addEventListener('contextmenu', (e) => { e.preventDefault(); bridge?.menu(); });
window.addEventListener('keydown', (e) => {
  if (!bridge || shotMode) {
    const s = { 1: 'idle', 2: 'listening', 3: 'thinking', 4: 'speaking' }[e.key];
    if (s) { face.setState(s); face.setAmplitude(s === 'speaking' ? 0.7 : 0); }
    if (e.key === '5') face.setMood(face.state.angry ? 'calm' : 'angry');
  }
});

// ---------- Electron bridge ----------
if (bridge) {
  bridge.onCursor(({ dx, dy }) => { const g = gaze(dx, dy); face.setGaze(g.nx, g.ny); });
  bridge.onCommand(async (cmd) => {
    if (cmd === 'brief') brief();
    if (cmd === 'ptt') { await audioCtx.resume(); listenFor(8000); chime(); }
    if (cmd === 'mute') { micMuted = !micMuted; $('mic-label').textContent = micMuted ? '· MIC OFF' : '· SAY "ULTRON"'; }
    if (cmd === 'angry') face.setMood(face.state.angry ? 'calm' : 'angry');
    if (cmd === 'approve:yes') decide('yes');
    if (cmd === 'approve:no') decide('no');
    if (cmd === 'dismiss') { clearTimeout(captionTimer); hideCaption(); }
    if (cmd.startsWith?.('ask:')) ask(cmd.slice(4));
  });
  bridge.onSize((s) => {
    size = s; applySizeClass();
    rawFace.tune?.(LOOK(size));
    if (!compact()) document.body.classList.remove('expanded');
    requestAnimationFrame(reportLayout);
    updateCard();
  });
}

// tell the app where the face sits in the window (for the eyes and the card)
function reportLayout() {
  if (!bridge) return;
  const r = $('stage').getBoundingClientRect();
  const big = !compact();
  bridge.layout({ size, cx: r.left + r.width / 2, cy: r.top + (big ? 190 : r.height / 2),
    disc: big ? { x: r.left, y: r.top, w: r.width, h: r.width } : { x: r.left, y: r.top, w: r.width, h: r.height } });
}
window.addEventListener('resize', () => requestAnimationFrame(reportLayout));
requestAnimationFrame(reportLayout);

async function boot() {
  if (shotMode) { document.body.classList.toggle('backdrop', params.has('backdrop')); $('status').style.visibility = 'hidden'; return; }
  if (bridge) cfg = await bridge.config();
  try {
    const h = await (await fetch(cfg.base + '/api/health')).json();
    setBrain(h.brain.now);
    if (h.face) { face.setTheme(h.face); document.body.classList.toggle('jarvis', h.face === 'jarvis'); }
    if (!h.ask_before_acting) { caption('Warning: ask-before-acting is OFF. Turn it back on in .env.'); if (compact()) hideCaptionSoon(15000); }
  } catch { $('brain-label').textContent = 'DEMO MODE · NO SERVER'; }
  if (cfg.token) {
    try {
      const ws = new WebSocket(cfg.base.replace('http', 'ws') + '/ws?token=' + encodeURIComponent(cfg.token));
      ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.type === 'reply') showReply(m); if (m.type === 'state' && !speaking) face.setState(m.state); };
    } catch (e) { console.warn('ws', e); }
    if (!params.has('selftest')) startMic();
  }
  setInterval(async () => { try { const h = await (await fetch(cfg.base + '/api/health')).json(); if (!speaking) setBrain(h.brain.now); } catch {} }, 15000);
}
boot();
