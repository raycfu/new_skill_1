// Ultron's floating face: a see-through, always-on-top window on your desktop.
// It starts Ultron's local server if it isn't running, sends the mouse position
// to the face (so the eyes follow your cursor everywhere on screen), and stops
// the server again when you quit.
//
// Sizes (right-click > Size, or ULTRON_FACE_SIZE=mini|small|large in .env):
//   mini  (default) a small round face in the corner. When Ultron listens, thinks or
//         talks, a caption card slides out next to it, then tucks away again.
//   small the same, a bit bigger.
//   large the original 380x540 face with its status bar, captions and buttons.
// The caption card is its own see-through window, so the face never jumps or resizes
// when it opens: only the card fades and slides in, and it's click-through except
// for the card itself.
const { app, BrowserWindow, screen, ipcMain, Menu, globalShortcut, systemPreferences, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SETTINGS_FILE = path.join(ROOT, 'data', 'face-settings.json');

// window sizes; the face's own layout for each size lives in renderer/style.css
const SIZES = {
  mini: { w: 124, h: 124, disc: { x: 12, y: 12, w: 100, h: 100 } },
  small: { w: 192, h: 192, disc: { x: 12, y: 12, w: 168, h: 168 } },
  large: { w: 380, h: 540, center: { x: 190, y: 190 } },
};
const EDGE = 10;                       // gap between the window and the screen edge (mini/small)
const CARD = { w: 330, h: 300, pad: 14, gap: 6 }; // caption card window; pad = room for its shadow

function envFile(key) {
  try {
    const m = fs.readFileSync(path.join(ROOT, '.env'), 'utf8').match(new RegExp(`^\\s*${key}\\s*=\\s*([^\\s#]*)`, 'm'));
    return m && m[1] ? m[1] : null;
  } catch { return null; }
}
const PORT = Number(process.env.ULTRON_PORT || envFile('ULTRON_PORT') || 8765);
const BASE = `http://127.0.0.1:${PORT}`;
const shotArg = process.argv.find((a) => a.startsWith('--screenshots='));
const selftestArg = process.argv.find((a) => a.startsWith('--selftest'));

let win = null;
let card = null;
let server = null;
let faceSize = 'mini';
let layout = null;      // where the face sits inside its window, reported by the page
let cardAnchor = '';
let lastCardModel = null;

// ---------- size setting ----------
const validSize = (s) => (SIZES[String(s || '').toLowerCase()] ? String(s).toLowerCase() : null);
function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) || {}; } catch { return {}; } }
function saveSettings(patch) {
  try { fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ ...readSettings(), ...patch }, null, 2)); }
  catch (e) { console.warn('could not save face settings', e.message); }
}
// A real environment variable always wins. Otherwise the last Size picked in the menu wins,
// unless ULTRON_FACE_SIZE in .env was changed after that pick.
function startSize() {
  const fromEnv = validSize(process.env.ULTRON_FACE_SIZE);
  if (fromEnv) return fromEnv;
  const dotenv = validSize(envFile('ULTRON_FACE_SIZE'));
  const s = readSettings();
  if (validSize(s.size) && (s.dotenvAtSave || null) === dotenv) return validSize(s.size);
  return dotenv || validSize(s.size) || 'mini';
}

// ---------- server ----------
async function healthy() {
  try { const r = await fetch(`${BASE}/api/health`); return r.ok; } catch { return false; }
}

async function ensureServer() {
  if (await healthy()) return true;
  const exe = path.join(ROOT, '.venv', 'bin', 'ultron');
  if (!fs.existsSync(exe)) return false;
  const log = fs.openSync(path.join(ROOT, 'data', 'server.log'), 'a');
  server = spawn(exe, ['serve'], { cwd: ROOT, stdio: ['ignore', log, log], env: { ...process.env, ULTRON_ROOT: ROOT } });
  for (let i = 0; i < 180; i++) {
    if (await healthy()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function token() {
  try { return fs.readFileSync(path.join(ROOT, 'data', '.session-token'), 'utf8').trim(); } catch { return ''; }
}

// ---------- windows ----------
const clamp = (v, a, b) => Math.min(Math.max(v, a), Math.max(a, b));
function cornerBounds(size, wa = screen.getPrimaryDisplay().workArea) {
  const S = SIZES[size];
  if (size === 'large') return { x: wa.x + wa.width - 400, y: wa.y + wa.height - 560, width: S.w, height: S.h };
  return { x: wa.x + wa.width - S.w - EDGE, y: wa.y + wa.height - S.h - EDGE, width: S.w, height: S.h };
}
// the face's centre and disc inside its window (from the page, or the defaults above)
function faceLayout() {
  const S = SIZES[faceSize];
  if (layout && layout.size === faceSize) return layout;
  const d = S.disc || { x: S.center.x - 180, y: S.center.y - 180, w: 360, h: 360 };
  return { cx: d.x + d.w / 2, cy: d.y + d.h / 2, disc: d };
}

const baseWebPrefs = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false };
const floatingWin = {
  transparent: true, frame: false, resizable: false, hasShadow: false, fullscreenable: false, maximizable: false, minimizable: false,
  alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#00000000', acceptFirstMouse: true,
};

function createWindow() {
  win = new BrowserWindow({ ...cornerBounds(faceSize), ...floatingWin, webPreferences: baseWebPrefs });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, 'index.html'), { query: { size: faceSize } });
  win.on('closed', () => { win = null; if (card && !card.isDestroyed()) card.destroy(); });
  if (faceSize !== 'large') ensureCard();

  // eyes follow the cursor anywhere on the screen, not just over the window
  const timer = setInterval(() => {
    if (!win || win.isDestroyed()) return clearInterval(timer);
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds();
    const L = faceLayout();
    win.webContents.send('ultron:cursor', { dx: p.x - (b.x + L.cx), dy: p.y - (b.y + L.cy) });
  }, 33);
}

// The caption card: its own click-through window next to the face.
function ensureCard({ offscreen = false } = {}) {
  if (card && !card.isDestroyed()) return card;
  card = new BrowserWindow({
    width: CARD.w, height: CARD.h, show: false, focusable: false, ...floatingWin,
    webPreferences: { ...baseWebPrefs, ...(offscreen ? { offscreen: true } : {}) },
  });
  cardAnchor = '';
  if (!offscreen) {
    card.setAlwaysOnTop(true, 'floating');
    card.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    card.setIgnoreMouseEvents(true, { forward: true });
  }
  card.loadFile(path.join(__dirname, 'index.html'), { query: { role: 'card' } });
  card.webContents.once('did-finish-load', () => {
    placeCard(true);
    if (lastCardModel) card.webContents.send('ultron:card', lastCardModel);
    if (!offscreen) card.showInactive();
  });
  card.on('closed', () => { card = null; });
  placeCard(true);
  return card;
}
function destroyCard() { if (card && !card.isDestroyed()) card.destroy(); card = null; }

// Card goes right under the face, lined up with its right edge, so what Ultron says reads as a
// caption below it. If there's no room below (face at the bottom of the screen) it sits above.
function placeCard(force = false) {
  if (!card || card.isDestroyed() || !win || win.isDestroyed()) return;
  const b = win.getBounds();
  const d = faceLayout().disc;
  const wa = screen.getDisplayMatching(b).workArea;
  const disc = { x: b.x + d.x, y: b.y + d.y, w: d.w, h: d.h };
  let side = 'left';                                   // card pinned to the window's right edge
  let x = disc.x + disc.w - CARD.w + CARD.pad;
  if (x + CARD.pad < wa.x) { side = 'right'; x = disc.x - CARD.pad; }
  let v = 'top';                                       // card hangs down from the window's top
  let y = disc.y + disc.h + CARD.gap - CARD.pad;
  if (y + CARD.h - CARD.pad > wa.y + wa.height) { v = 'bottom'; y = disc.y - CARD.gap - CARD.h + CARD.pad; }
  x = clamp(x, wa.x - CARD.pad, wa.x + wa.width - CARD.w + CARD.pad);
  card.setBounds({ x: Math.round(x), y: Math.round(y), width: CARD.w, height: CARD.h });
  const anchor = `${side}-${v}`;
  if (force || anchor !== cardAnchor) {
    cardAnchor = anchor;
    card.webContents.send('ultron:card-anchor', { side, v, disc: d.h });
  }
}

function setSize(size, { save = true } = {}) {
  size = validSize(size);
  if (!size || !win || win.isDestroyed()) return;
  if (save) saveSettings({ size, dotenvAtSave: validSize(envFile('ULTRON_FACE_SIZE')) });
  if (size === faceSize) return;
  const prev = faceSize;
  faceSize = size;
  layout = null;
  const S = SIZES[size];
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  // keep the face in the same corner of the screen it was in
  const atCorner = prev && Math.abs(b.x + b.width - (wa.x + wa.width)) < 60 && Math.abs(b.y + b.height - (wa.y + wa.height)) < 60;
  let nb = atCorner ? cornerBounds(size, wa) : { x: b.x + b.width - S.w, y: b.y + b.height - S.h, width: S.w, height: S.h };
  nb.x = clamp(nb.x, wa.x, wa.x + wa.width - S.w);
  nb.y = clamp(nb.y, wa.y, wa.y + wa.height - S.h);
  win.setBounds(nb);
  win.webContents.send('ultron:size', size);
  if (size === 'large') destroyCard(); else { ensureCard(); placeCard(true); }
}

function menu() {
  const send = (c) => () => win && win.webContents.send('ultron:command', c);
  const sizeItem = (id, label) => ({ label, type: 'radio', checked: faceSize === id, click: () => setSize(id) });
  Menu.buildFromTemplate([
    { label: 'Morning brief', click: send('brief') },
    { label: 'Talk (no wake word)    ⌘⇧U', click: send('ptt') },
    { label: 'Mute / unmute microphone', click: send('mute') },
    { type: 'separator' },
    { label: 'Size', submenu: [sizeItem('mini', 'Mini'), sizeItem('small', 'Small'), sizeItem('large', 'Large')] },
    { label: 'Angry face (demo)', click: send('angry') },
    { label: 'Move to bottom-right', click: () => { const wa = screen.getDisplayMatching(win.getBounds()).workArea; win.setBounds(cornerBounds(faceSize, wa)); placeCard(); } },
    { type: 'separator' },
    { label: 'Quit Ultron', click: () => app.quit() },
  ]).popup({ window: win });
}

function wireIpc() {
  ipcMain.on('ultron:drag', (e, { dx, dy }) => {
    if (!win || e.sender !== win.webContents) return;
    const [x, y] = win.getPosition();
    win.setPosition(x + Math.round(dx), y + Math.round(dy));
    placeCard();
  });
  ipcMain.on('ultron:menu', menu);
  ipcMain.on('ultron:layout', (e, l) => {
    if (!win || e.sender !== win.webContents || !l || !l.disc) return;
    layout = { size: l.size, cx: Number(l.cx), cy: Number(l.cy), disc: { x: Number(l.disc.x), y: Number(l.disc.y), w: Number(l.disc.w), h: Number(l.disc.h) } };
    placeCard();
  });
  // face page -> caption card
  ipcMain.on('ultron:card', (e, model) => {
    if (!win || e.sender !== win.webContents) return;
    lastCardModel = model;
    if (card && !card.isDestroyed()) card.webContents.send('ultron:card', model);
  });
  // caption card -> face page (YES / NO / dismiss)
  ipcMain.on('ultron:card-action', (e, action) => {
    if (!card || e.sender !== card.webContents || !win) return;
    if (action === 'yes' || action === 'no') win.webContents.send('ultron:command', `approve:${action}`);
    if (action === 'dismiss') win.webContents.send('ultron:command', 'dismiss');
  });
  // the card catches the mouse only while it's over the visible card
  ipcMain.on('ultron:hit', (e, over) => {
    if (!card || e.sender !== card.webContents) return;
    card.setIgnoreMouseEvents(!over, { forward: true });
  });
}

// ---------- screenshots ----------
async function screenshots(dir) {
  // Renders the real face offscreen (no window appears) and saves PNGs of each state.
  const out = path.resolve(process.cwd(), dir);
  fs.mkdirSync(out, { recursive: true });
  const shots = [
    ['face-idle', { state: 'idle', mood: 'calm', amp: 0, gx: 0, gy: 0 }],
    ['face-looking-left', { state: 'idle', mood: 'calm', amp: 0, gx: -0.8, gy: -0.2 }],
    ['face-looking-right-down', { state: 'idle', mood: 'calm', amp: 0, gx: 0.85, gy: 0.5 }],
    ['face-listening', { state: 'listening', mood: 'calm', amp: 0, gx: 0, gy: 0 }],
    ['face-thinking', { state: 'thinking', mood: 'calm', amp: 0, gx: 0.2, gy: 0 }],
    ['face-speaking', { state: 'speaking', mood: 'calm', amp: 0.8, gx: 0.1, gy: 0.05 }],
    ['face-angry', { state: 'speaking', mood: 'angry', amp: 0.55, gx: 0, gy: 0.1 }],
    ['face-jarvis-theme', { state: 'speaking', mood: 'calm', amp: 0.5, gx: 0, gy: 0, theme: 'jarvis' }],
  ];
  const line = (s) => (s.mood === 'angry' ? 'You said you would answer those three client emails. Three days ago. Do it now, or tell me to drop it.' : s.theme === 'jarvis' ? 'Good morning. Three things today, and the first is your 10 o\'clock with Sam.' : 'Three client emails since Thursday. Unanswered. Answer them before lunch.');
  const setFace = (s) => `(() => { const f = window.__ultronFace; f.setTheme(${JSON.stringify(s.theme || 'ultron')}); document.body.classList.toggle('jarvis', ${s.theme === 'jarvis'}); f.setState(${JSON.stringify(s.state)}); f.setMood(${JSON.stringify(s.mood)}); f.setAmplitude(${s.amp}); f.setGaze(${s.gx}, ${s.gy}); return true; })()`;
  // rendered at 2x (retina) so the PNGs stay sharp in the README and in the video
  const scale = Number((process.argv.find((a) => a.startsWith('--shot-scale=')) || '=2').split('=')[1]) || 2;
  const offscreen = (w, h, query) => {
    const bw = new BrowserWindow({ width: w * scale, height: h * scale, show: false, transparent: true, frame: false, backgroundColor: '#00000000', webPreferences: { offscreen: true, backgroundThrottling: false, zoomFactor: scale } });
    bw.webContents.setFrameRate(60);
    bw.webContents.on('console-message', (e) => { if (/error/i.test(e.message || '')) console.log('page:', e.message); });
    bw.webContents.on('render-process-gone', (_e, d) => console.log('renderer gone', d));
    return bw.loadFile(path.join(__dirname, 'index.html'), { query }).then(() => new Promise((r) => setTimeout(() => r(bw), 1500)));
  };
  const save = async (bw, name) => {
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await bw.webContents.capturePage()).toPNG());
    console.log('saved', file);
  };

  const only = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];
  // the large face (the README pictures)
  if (only !== 'mini') {
  const w = await offscreen(380, 540, { screenshot: '1', size: 'large' });
  for (const backdrop of [true, false]) {
    await w.webContents.executeJavaScript(`document.body.classList.toggle('backdrop', ${backdrop}); true`);
    for (const [name, s] of shots) {
      await w.webContents.executeJavaScript(`(() => { ${setFace(s)}; const c = document.getElementById('caption'); c.classList.toggle('hidden', ${!(s.state === 'speaking')}); c.textContent = ${JSON.stringify(line(s))}; return true; })()`);
      await new Promise((r) => setTimeout(r, 1400));
      await save(w, `${name}${backdrop ? '' : '-transparent'}`);
    }
  }
  w.destroy();
  }

  // the mini face in the corner of a desktop, then with its caption card open
  const m = await offscreen(520, 300, { screenshot: '1', size: 'mini', preview: '1', backdrop: '1' });
  const mini = [
    ['face-mini', { state: 'idle', mood: 'calm', amp: 0, gx: -0.35, gy: -0.15 }, null],
    ['face-mini-speaking', { state: 'speaking', mood: 'calm', amp: 0.75, gx: -0.3, gy: -0.05 }, { open: true, state: 'speaking', brain: 'cloud', you: 'any new emails?', text: line({}) }],
  ];
  // --mini-extra: a few more states, handy when restyling the card (not used by the README)
  if (process.argv.includes('--mini-extra')) mini.push(
    ['face-mini-hover', { state: 'idle', mood: 'calm', amp: 0, gx: 0, gy: 0, hover: true }, null],
    ['face-mini-listening', { state: 'listening', mood: 'calm', amp: 0, gx: 0, gy: 0 }, { open: true, state: 'listening', brain: 'cloud' }],
    ['face-mini-thinking', { state: 'thinking', mood: 'calm', amp: 0, gx: 0, gy: 0 }, { open: true, state: 'thinking', brain: 'local', you: 'what is on my screen?' }],
    ['face-mini-approval', { state: 'idle', mood: 'calm', amp: 0, gx: -0.3, gy: 0 }, { open: true, state: 'idle', brain: 'cloud', text: 'Draft is ready. Sending it to Sam now?', approval: { summary: 'send an email to Sam' } }],
    ['face-mini-angry', { state: 'speaking', mood: 'angry', amp: 0.6, gx: -0.3, gy: 0 }, { open: true, state: 'speaking', angry: true, brain: 'cloud', text: line({ mood: 'angry' }) }],
  );
  for (const [name, s, model] of mini) {
    await m.webContents.executeJavaScript(`(() => { document.body.classList.toggle('show-controls', ${!!s.hover}); ${setFace(s)}; window.__ultronPreviewCard(${JSON.stringify(model || { open: false })}); return true; })()`);
    await new Promise((r) => setTimeout(r, 1400));
    await save(m, name);
  }
  m.destroy();
}

// ---------- selftest ----------
async function selftest(outFile) {
  // Offscreen run of the REAL app against the running server: no window, no microphone.
  // Runs the default mini face plus its caption card, the way it runs on the desktop.
  const ok = await ensureServer();
  if (!ok) { console.log('SELFTEST FAIL: server not reachable'); return 1; }
  ipcMain.handle('ultron:config', () => ({ base: BASE, token: token() }));
  wireIpc();
  faceSize = 'mini';
  const S = SIZES.mini;
  win = new BrowserWindow({ width: S.w, height: S.h, show: false, transparent: true, frame: false, backgroundColor: '#00000000',
    webPreferences: { ...baseWebPrefs, offscreen: true } });
  const errors = [];
  const watch = (wc) => wc.on('console-message', (e) => { const msg = e.message || ''; if (/error|fail|refused/i.test(msg)) errors.push(msg); });
  watch(win.webContents);
  win.webContents.setFrameRate(60);
  ensureCard({ offscreen: true });
  watch(card.webContents);
  await win.loadFile(path.join(__dirname, 'index.html'), { query: { selftest: '1', size: 'mini' } });
  await new Promise((r) => setTimeout(r, 2500));
  win.webContents.send('ultron:command', 'ask:what time is it');
  await new Promise((r) => setTimeout(r, 5000));
  const caption = await win.webContents.executeJavaScript("document.getElementById('caption').textContent + ' | ' + document.getElementById('brain-label').textContent");
  const cardText = await card.webContents.executeJavaScript("(document.getElementById('card').classList.contains('open') ? 'OPEN: ' : 'CLOSED: ') + document.getElementById('card-text').textContent");
  if (outFile) fs.writeFileSync(path.resolve(process.cwd(), outFile), (await win.webContents.capturePage()).toPNG());
  const fps = await win.webContents.executeJavaScript(`new Promise((res) => { let n = 0; const t0 = performance.now(); const tick = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t0) / 1000))); }; requestAnimationFrame(tick); })`);
  console.log('SELFTEST caption:', caption);
  console.log('SELFTEST caption card:', cardText);
  console.log('SELFTEST frames per second (offscreen, capped at 60):', fps);
  console.log('SELFTEST console errors:', errors.length ? errors : 'none');
  destroyCard();
  win.destroy();
  return /It's \d/.test(caption) && /^OPEN: .*It's \d/.test(cardText) ? 0 : 1;
}

// Stop the server we started: SIGTERM first so it can stop its own Ollama, SIGKILL only if it hangs.
function stopServer(timeoutMs = 9000) {
  return new Promise((resolve) => {
    if (!server || server.exitCode !== null || server.signalCode) return resolve();
    const t = setTimeout(() => { try { server.kill('SIGKILL'); } catch {} resolve(); }, timeoutMs);
    server.once('exit', () => { clearTimeout(t); resolve(); });
    try { server.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
  });
}

app.whenReady().then(async () => {
  if (selftestArg) {
    const code = await selftest(selftestArg.split('=')[1]);
    await stopServer(); // app.exit() skips will-quit, so stop the test server we started here
    app.exit(code);
    return;
  }
  if (shotArg) {
    await screenshots(shotArg.split('=')[1]);
    app.quit();
    return;
  }
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  if (process.platform === 'darwin') {
    app.dock?.hide();
    try { await systemPreferences.askForMediaAccess('microphone'); } catch {}
  }
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  faceSize = startSize();
  const ok = await ensureServer();
  if (!ok) console.error('Ultron server did not start. Run "ultron doctor" in the ultron folder.');
  ipcMain.handle('ultron:config', () => ({ base: BASE, token: token() }));
  wireIpc();
  createWindow();
  screen.on('display-metrics-changed', () => placeCard());
  globalShortcut.register('CommandOrControl+Shift+U', () => win && win.webContents.send('ultron:command', 'ptt'));
  globalShortcut.register('CommandOrControl+Shift+B', () => win && win.webContents.send('ultron:command', 'brief'));
});

let quitting = false;
app.on('will-quit', (e) => {
  globalShortcut.unregisterAll();
  if (quitting || !server || server.exitCode !== null) return;
  e.preventDefault(); quitting = true;
  stopServer().then(() => app.quit());
});
// the screenshot tool opens its offscreen windows one after another, so it quits by itself
app.on('window-all-closed', () => { if (!shotArg) app.quit(); });
