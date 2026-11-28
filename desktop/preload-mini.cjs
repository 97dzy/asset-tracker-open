// 悬浮小窗的 preload：只暴露几个窗口动作，不碰任何文件/Node 能力
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  openMain: () => ipcRenderer.send('mini:open-main'),
  closeMini: () => ipcRenderer.send('mini:close'),
  toggleAlwaysTop: () => ipcRenderer.invoke('mini:toggle-ontop'),
  getAlwaysTop: () => ipcRenderer.invoke('mini:get-ontop'),
  getEdgeDock: () => ipcRenderer.invoke('mini:get-dock'),
  setEdgeDock: (options) => ipcRenderer.invoke('mini:set-dock', options),
  onEdgeDock: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('mini:dock-state', listener);
    return () => ipcRenderer.removeListener('mini:dock-state', listener);
  },
  setMiniChartExpanded: (expanded) => ipcRenderer.invoke('mini:chart-expanded', Boolean(expanded)),
});
