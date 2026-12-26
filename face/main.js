// Ultron's floating face: a see-through, always-on-top window on your desktop.
// It starts Ultron's local server if it isn't running, sends the mouse position
// to the face (so the eyes follow your cursor everywhere on screen), and stops
// the server again when you quit.
const { app, BrowserWindow, screen, ipcMain, Menu, globalShortcut, systemPreferences, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const FACE_CENTER_Y = 190; // px from the top of the window

function envPort() {
  try {
    const m = fs.readFileSync(path.join(ROOT, '.env'), 'utf8').match(/^\s*ULTRON_PORT\s*=\s*(\d+)/m);
    return m ? Number(m[1]) : null;
  } catch { return null; }
}
const PORT = Number(process.env.ULTRON_PORT || envPort() || 8765);
const BASE = `http://127.0.0.1:${PORT}`;
const shotArg = process.argv.find((a) => a.startsWith('--screenshots='));
const selftestArg = process.argv.find((a) => a.startsWith('--selftest'));

let win = null;
let server = null;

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

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  win = new BrowserWindow({
    width: 380, height: 540,
    x: workArea.x + workArea.width - 400, y: workArea.y + workArea.height - 560,
    transparent: true, frame: false, resizable: false, hasShadow: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, 'index.html'));

  // eyes follow the cursor anywhere on the screen, not just over the window
  const timer = setInterval(() => {
    if (!win || win.isDestroyed()) return clearInterval(timer);
    const p = screen.getCursorScreenPoint();
    const b = win.getBounds();
    win.webContents.send('ultron:cursor', { dx: p.x - (b.x + b.width / 2), dy: p.y - (b.y + FACE_CENTER_Y) });
  }, 33);
}

function menu() {
  const send = (c) => () => win && win.webContents.send('ultron:command', c);
  Menu.buildFromTemplate([
    { label: 'Morning brief', click: send('brief') },
    { label: 'Talk (no wake word)    ⌘⇧U', click: send('ptt') },
    { label: 'Mute / unmute microphone', click: send('mute') },
    { type: 'separator' },
    { label: 'Angry face (demo)', click: send('angry') },
    { label: 'Move to bottom-right', click: () => { const { workArea } = screen.getPrimaryDisplay(); win.setPosition(workArea.x + workArea.width - 400, workArea.y + workArea.height - 560); } },
    { type: 'separator' },
    { label: 'Quit Ultron', click: () => app.quit() },
  ]).popup({ window: win });
}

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
  // rendered at 2x (retina) so the PNGs stay sharp in the README and in the video
  const scale = Number((process.argv.find((a) => a.startsWith('--shot-scale=')) || '=2').split('=')[1]) || 2;
  const w = new BrowserWindow({ width: 380 * scale, height: 540 * scale, show: false, transparent: true, frame: false, backgroundColor: '#00000000', webPreferences: { offscreen: true, backgroundThrottling: false, zoomFactor: scale } });
  w.webContents.setFrameRate(60);
  await w.loadFile(path.join(__dirname, 'index.html'), { query: { screenshot: '1' } });
  await new Promise((r) => setTimeout(r, 1500));
  for (const backdrop of [true, false]) {
    await w.webContents.executeJavaScript(`document.body.classList.toggle('backdrop', ${backdrop}); true`);
    for (const [name, s] of shots) {
      await w.webContents.executeJavaScript(`(() => { const f = window.__ultronFace; f.setTheme(${JSON.stringify(s.theme || 'ultron')}); document.body.classList.toggle('jarvis', ${s.theme === 'jarvis'}); f.setState(${JSON.stringify(s.state)}); f.setMood(${JSON.stringify(s.mood)}); f.setAmplitude(${s.amp}); f.setGaze(${s.gx}, ${s.gy}); const c = document.getElementById('caption'); c.classList.toggle('hidden', ${!(s.state === 'speaking')}); c.textContent = ${JSON.stringify(s.mood === 'angry' ? 'You said you would answer those three client emails. Three days ago. Do it now, or tell me to drop it.' : s.theme === 'jarvis' ? 'Good morning. Three things today, and the first is your 10 o\'clock with Sam.' : 'Three client emails since Thursday. Unanswered. Answer them before lunch.')}; return true; })()`);
      await new Promise((r) => setTimeout(r, 1400));
      const img = await w.webContents.capturePage();
      const file = path.join(out, `${name}${backdrop ? '' : '-transparent'}.png`);
      fs.writeFileSync(file, img.toPNG());
      console.log('saved', file);
    }
  }
  w.destroy();
}

async function selftest(outFile) {
  // Offscreen run of the REAL app against the running server: no window, no microphone.
  const ok = await ensureServer();
  if (!ok) { console.log('SELFTEST FAIL: server not reachable'); return 1; }
  ipcMain.handle('ultron:config', () => ({ base: BASE, token: token() }));
  const w = new BrowserWindow({ width: 380, height: 540, show: false, transparent: true, frame: false, backgroundColor: '#00000000',
    webPreferences: { offscreen: true, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const errors = [];
  w.webContents.on('console-message', (e) => { const m = e.message || ''; if (/error|fail|refused/i.test(m)) errors.push(m); });
  w.webContents.setFrameRate(60);
  await w.loadFile(path.join(__dirname, 'index.html'), { query: { selftest: '1' } });
  await new Promise((r) => setTimeout(r, 2500));
  w.webContents.send('ultron:command', 'ask:what time is it');
  await new Promise((r) => setTimeout(r, 5000));
  const caption = await w.webContents.executeJavaScript("document.getElementById('caption').textContent + ' | ' + document.getElementById('brain-label').textContent");
  if (outFile) fs.writeFileSync(path.resolve(process.cwd(), outFile), (await w.webContents.capturePage()).toPNG());
  const fps = await w.webContents.executeJavaScript(`new Promise((res) => { let n = 0; const t0 = performance.now(); const tick = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t0) / 1000))); }; requestAnimationFrame(tick); })`);
  console.log('SELFTEST caption:', caption);
  console.log('SELFTEST frames per second (offscreen, capped at 60):', fps);
  console.log('SELFTEST console errors:', errors.length ? errors : 'none');
  w.destroy();
  return /It's \d/.test(caption) ? 0 : 1;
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
  const ok = await ensureServer();
  if (!ok) console.error('Ultron server did not start. Run "ultron doctor" in the ultron folder.');
  ipcMain.handle('ultron:config', () => ({ base: BASE, token: token() }));
  ipcMain.on('ultron:drag', (_e, { dx, dy }) => { if (!win) return; const [x, y] = win.getPosition(); win.setPosition(x + Math.round(dx), y + Math.round(dy)); });
  ipcMain.on('ultron:menu', menu);
  createWindow();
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
app.on('window-all-closed', () => app.quit());
