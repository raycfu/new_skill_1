// Makes a PLACEHOLDER face image (assets/ultron-face.png) by rendering the shader face
// once, at 2048x2048, on black, with the HUD ring, embers and background glow switched off.
// Replace ultron-face.png with the real image whenever it's ready; nothing else changes.
//   cd face && ./node_modules/.bin/electron assets/make-placeholder.cjs [--size=2048]
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const SIZE = Number((process.argv.find((a) => a.startsWith('--size=')) || '=2048').split('=')[1]) || 2048;
const OUT = path.join(__dirname, 'ultron-face.png');

const PAGE = `<!doctype html><html><body style="margin:0;background:#000">
<canvas id="c" style="width:${SIZE}px;height:${SIZE}px;display:block"></canvas>
<script type="module">
  // strip the background layers out of the shader before it compiles
  const orig = WebGL2RenderingContext.prototype.shaderSource;
  WebGL2RenderingContext.prototype.shaderSource = function (s, src) {
    src = src.replace('bg *= smoothstep(1.0, 0.9, max(abs(uv.x), abs(uv.y)));', 'bg = vec3(0.0);');
    return orig.call(this, s, src);
  };
  const { createFace } = await import(${JSON.stringify('file://' + path.resolve(__dirname, '../renderer/face_sdf.mjs'))});
  const c = document.getElementById('c');
  const f = createFace(c, { preserve: true, scale: 1, halo: false });
  f.setState('idle'); f.setMood('calm'); f.setGaze(0, 0);
  for (let i = 0; i < 90; i++) f.renderOnce();
  const out = document.createElement('canvas'); out.width = c.width; out.height = c.height;
  const g = out.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, out.width, out.height); g.drawImage(c, 0, 0);
  window.__png = out.toDataURL('image/png');
  window.__size = c.width + 'x' + c.height;
</script></body></html>`;

app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.whenReady().then(async () => {
  const tmp = path.join(app.getPath('temp'), 'ultron-placeholder.html');
  fs.writeFileSync(tmp, PAGE);
  const w = new BrowserWindow({ width: SIZE, height: SIZE, show: false, webPreferences: { offscreen: true, zoomFactor: 1 } });
  w.webContents.on('console-message', (e) => console.log('[page]', e.message));
  await w.loadFile(tmp);
  let png = null;
  for (let i = 0; i < 100 && !png; i++) { await new Promise((r) => setTimeout(r, 200)); png = await w.webContents.executeJavaScript('window.__png || null'); }
  if (!png) { console.error('placeholder: no image'); app.exit(1); return; }
  fs.writeFileSync(OUT, Buffer.from(png.split(',')[1], 'base64'));
  console.log('saved', OUT, await w.webContents.executeJavaScript('window.__size'));
  fs.unlinkSync(tmp);
  w.destroy();
  app.quit();
});
