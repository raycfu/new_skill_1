// The only bridge between the face page and the computer. The page gets
// the server address + session token, the cursor position and a few commands.
// The caption card (a second, click-through window next to the mini face) gets
// what to show, and sends back YES / NO.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ultron', {
  config: () => ipcRenderer.invoke('ultron:config'),
  drag: (dx, dy) => ipcRenderer.send('ultron:drag', { dx, dy }),
  menu: () => ipcRenderer.send('ultron:menu'),
  onCursor: (fn) => ipcRenderer.on('ultron:cursor', (_e, p) => fn(p)),
  onCommand: (fn) => ipcRenderer.on('ultron:command', (_e, c) => fn(c)),
  // size + layout
  onSize: (fn) => ipcRenderer.on('ultron:size', (_e, s) => fn(s)),
  layout: (l) => ipcRenderer.send('ultron:layout', l),
  // caption card
  card: (model) => ipcRenderer.send('ultron:card', model),
  onCard: (fn) => ipcRenderer.on('ultron:card', (_e, m) => fn(m)),
  onCardAnchor: (fn) => ipcRenderer.on('ultron:card-anchor', (_e, a) => fn(a)),
  cardAction: (a) => ipcRenderer.send('ultron:card-action', a),
  hit: (over) => ipcRenderer.send('ultron:hit', !!over),
});
