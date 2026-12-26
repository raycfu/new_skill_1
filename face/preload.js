// The only bridge between the face page and the computer. The page gets
// the server address + session token, the cursor position and a few commands.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ultron', {
  config: () => ipcRenderer.invoke('ultron:config'),
  drag: (dx, dy) => ipcRenderer.send('ultron:drag', { dx, dy }),
  menu: () => ipcRenderer.send('ultron:menu'),
  onCursor: (fn) => ipcRenderer.on('ultron:cursor', (_e, p) => fn(p)),
  onCommand: (fn) => ipcRenderer.on('ultron:command', (_e, c) => fn(c)),
});
