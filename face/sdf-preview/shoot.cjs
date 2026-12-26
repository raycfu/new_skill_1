// Renders the SDF face offscreen in Electron and saves PNGs of each state.
//   face/node_modules/.bin/electron face/sdf-preview/shoot.cjs [--out=docs/screenshots/sdf] [--only=idle,angry] [--bench] [--compare]
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const has = (k) => process.argv.includes(`--${k}`);
const REPO = path.resolve(__dirname, '..', '..');
const OUT = path.resolve(REPO, arg('out', 'docs/screenshots/sdf'));
const SCALE = 2;

const SHOTS = [
  ['face-idle', { state: 'idle', mood: 'calm', amp: 0, gx: 0, gy: 0 }],
  ['face-listening', { state: 'listening', mood: 'calm', amp: 0, gx: 0, gy: 0 }],
  ['face-thinking', { state: 'thinking', mood: 'calm', amp: 0, gx: 0.2, gy: 0 }],
  ['face-speaking', { state: 'speaking', mood: 'calm', amp: 0.8, gx: 0.1, gy: 0.05 }],
  ['face-angry', { state: 'speaking', mood: 'angry', amp: 0.55, gx: 0, gy: 0.1 }],
  ['face-looking-left', { state: 'idle', mood: 'calm', amp: 0, gx: -0.8, gy: -0.2 }],
  ['face-looking-right-down', { state: 'idle', mood: 'calm', amp: 0, gx: 0.85, gy: 0.5 }],
  ['face-jarvis-theme', { state: 'speaking', mood: 'calm', amp: 0.5, gx: 0, gy: 0, theme: 'jarvis' }],
];

app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

async function shots() {
  fs.mkdirSync(OUT, { recursive: true });
  const only = arg('only', '').split(',').filter(Boolean);
  const w = new BrowserWindow({ width: 380 * SCALE, height: 540 * SCALE, show: false, transparent: true, frame: false, backgroundColor: '#00000000',
    webPreferences: { offscreen: true, backgroundThrottling: false, zoomFactor: SCALE } });
  w.webContents.setFrameRate(60);
  w.webContents.on('console-message', (e) => console.log('[page]', e.message));
  await w.loadFile(path.join(__dirname, 'index.html'), { query: { shot: '1' } });
  await new Promise((r) => setTimeout(r, 1200));
  const backs = has('dark-only') ? [true] : [true, false];
  for (const backdrop of backs) {
    await w.webContents.executeJavaScript(`document.body.classList.toggle('backdrop', ${backdrop}); true`);
    for (const [name, s] of SHOTS) {
      if (only.length && !only.some((o) => name.includes(o))) continue;
      await w.webContents.executeJavaScript(`(() => { const f = window.__face; f.setTheme(${JSON.stringify(s.theme || 'ultron')}); f.setState(${JSON.stringify(s.state)}); f.setMood(${JSON.stringify(s.mood)}); f.setAmplitude(${s.amp}); f.setGaze(${s.gx}, ${s.gy}); return true; })()`);
      await new Promise((r) => setTimeout(r, 1500));
      const img = await w.webContents.capturePage();
      const file = path.join(OUT, `${name}${backdrop ? '' : '-transparent'}.png`);
      fs.writeFileSync(file, img.toPNG());
      console.log('saved', path.relative(REPO, file));
    }
  }
  w.destroy();
}

async function bench() {
  // a visible-size (but hidden) window at the real app size: 380x380 face canvas at 2x
  const w = new BrowserWindow({ width: 380, height: 540, show: false, webPreferences: { backgroundThrottling: false } });
  await w.loadFile(path.join(__dirname, 'index.html'), { query: { shot: '1', scale: arg('scale', '2') } });
  await new Promise((r) => setTimeout(r, 1500));
  const res = await w.webContents.executeJavaScript(`(() => { const f = window.__face; const out = {};
    const c = document.getElementById('face');
    f.benchmark(120); for (const [st, mood, amp] of [['idle','calm',0],['listening','calm',0],['speaking','angry',0.8],['thinking','calm',0]]) { f.setState(st); f.setMood(mood); f.setAmplitude(amp); f.benchmark(30); out[st + '-' + mood] = +f.benchmark(200).toFixed(2); }
    out.canvas = c.width + 'x' + c.height;
    const gl = c.getContext('webgl2'); const dbg = gl.getExtension('WEBGL_debug_renderer_info'); out.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return out; })()`);
  console.log('BENCH ms/frame', JSON.stringify(res));
  w.destroy();
}

async function compare() {
  const shotsDir = path.resolve(REPO, 'docs/screenshots');
  const w = new BrowserWindow({ width: 1520, height: 1240, show: false, webPreferences: { offscreen: true } });
  const img = (p) => 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
  const crop = (src, label) => `<figure><div class="c"><img src="${src}"></div><figcaption>${label}</figcaption></figure>`;
  const html = `<html><body style="margin:0;background:#07080b;font:600 22px -apple-system,sans-serif;color:#ddd">
  <style>.row{display:flex;gap:0} figure{margin:0;width:380px} .c{width:380px;height:560px;overflow:hidden} .c img{width:380px;display:block;margin-top:0}
  figcaption{padding:10px 0 18px;text-align:center;font-size:17px;letter-spacing:.06em} h2{margin:0;padding:18px 0 8px;text-align:center;font-size:20px;letter-spacing:.14em;color:#999}</style>
  <div class="row"><div style="width:760px"><h2>CURRENT (face3d.mjs)</h2></div><div style="width:760px"><h2>NEW (face_sdf.mjs)</h2></div></div>
  <div class="row">${crop(img(path.join(shotsDir, 'face-idle.png')), 'idle')}${crop(img(path.join(shotsDir, 'face-angry.png')), 'angry, speaking')}
  ${crop(img(path.join(OUT, 'face-idle.png')), 'idle')}${crop(img(path.join(OUT, 'face-angry.png')), 'angry, speaking')}</div></body></html>`;
  const tmp = path.join(app.getPath('temp'), 'ultron-sdf-compare.html');
  fs.writeFileSync(tmp, html);
  await w.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 800));
  const shot = await w.webContents.capturePage({ x: 0, y: 0, width: 1520, height: 660 });
  fs.writeFileSync(path.join(OUT, 'compare.png'), shot.toPNG());
  fs.unlinkSync(tmp);
  console.log('saved', path.relative(REPO, path.join(OUT, 'compare.png')));
  w.destroy();
}

async function refCompare() {
  // the client's style reference next to ours (style and quality, not likeness)
  const w = new BrowserWindow({ width: 1640, height: 510, show: false, webPreferences: { offscreen: true } });
  const img = (p) => 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
  const html = `<html><body style="margin:0;overflow:hidden;background:#050506;font:600 16px -apple-system,sans-serif;color:#aaa;display:flex;gap:16px;padding:16px;box-sizing:border-box">
  <figure style="margin:0"><img src="${img(path.resolve(REPO, '_upstream/refs/style-ref.png'))}" style="height:440px;display:block"><figcaption style="padding-top:10px;text-align:center">STYLE REFERENCE</figcaption></figure>
  <figure style="margin:0"><div style="width:440px;height:440px;overflow:hidden"><img src="${img(path.join(OUT, 'face-idle.png'))}" style="width:440px;display:block"></div><figcaption style="padding-top:10px;text-align:center">OURS: idle</figcaption></figure>
  <figure style="margin:0"><div style="width:440px;height:440px;overflow:hidden"><img src="${img(path.join(OUT, 'face-angry.png'))}" style="width:440px;display:block"></div><figcaption style="padding-top:10px;text-align:center">OURS: angry</figcaption></figure>
  </body></html>`;
  const tmp = path.join(OUT, '_ref.html');
  fs.writeFileSync(tmp, html);
  await w.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 800));
  const shot = await w.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'ref-compare.png'), shot.toPNG());
  fs.unlinkSync(tmp);
  console.log('saved', path.relative(REPO, path.join(OUT, 'ref-compare.png')));
  w.destroy();
}

async function sheet() {
  // contact sheet of every state (face area only), handy for review
  const suffix = has('transparent') ? '-transparent' : '';
  const w = new BrowserWindow({ width: 1520, height: 840, show: false, transparent: true, backgroundColor: '#00000000', webPreferences: { offscreen: true } });
  const img = (p) => 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
  const cells = SHOTS.map(([name]) => `<figure><div class="c"><img src="${img(path.join(OUT, name + suffix + '.png'))}"></div><figcaption>${name.replace('face-', '')}</figcaption></figure>`).join('');
  const html = `<html><body style="margin:0;background:${suffix ? 'repeating-conic-gradient(#3a3f48 0% 25%, #23272e 0% 50%) 0 0/24px 24px' : '#07080b'};font:600 15px -apple-system,sans-serif;color:#ccc">
  <style>body{display:flex;flex-wrap:wrap} figure{margin:0;width:380px} .c{width:380px;height:380px;overflow:hidden} .c img{width:380px;display:block}
  figcaption{padding:6px 0 10px;text-align:center;letter-spacing:.08em}</style>${cells}</body></html>`;
  const tmp = path.join(OUT, '_sheet.html');
  fs.writeFileSync(tmp, html);
  await w.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 800));
  const shot = await w.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, `sheet${suffix}.png`), shot.toPNG());
  fs.unlinkSync(tmp);
  console.log('saved', path.relative(REPO, path.join(OUT, `sheet${suffix}.png`)));
  w.destroy();
}

app.whenReady().then(async () => {
  try {
    if (has('bench')) await bench();
    else if (has('compare')) await compare();
    else if (has('sheet')) await sheet();
    else if (has('refcompare')) await refCompare();
    else await shots();
  } catch (e) { console.error(e); }
  app.quit();
});
