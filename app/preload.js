'use strict';
const { contextBridge, ipcRenderer } = require('electron');


const on = (ch) => (cb) => {
  const h = (_e, d) => cb(d);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('ksb', {
  setupStatus: () => ipcRenderer.invoke('setup:status'),
  runSetup: (opts) => ipcRenderer.invoke('setup:run', opts),
  onSetupProgress: on('setup:progress'),
  startEngine: () => ipcRenderer.invoke('engine:start'),
  restartEngine: () => ipcRenderer.invoke('engine:restart'),
  updateYtdlp: () => ipcRenderer.invoke('engine:update-ytdlp'),
  engineLog: () => ipcRenderer.invoke('engine:log'),
  onEngineLog: on('engine:log'),
  onEngineExit: on('engine:exit'),
  openAudio: () => ipcRenderer.invoke('dialog:open-audio'),
  openPackage: () => ipcRenderer.invoke('dialog:open-package'),
  chooseFolder: (title) => ipcRenderer.invoke('dialog:choose-folder', title),
  openPath: (p) => ipcRenderer.invoke('shell:open-path', p),
  openLogs: () => ipcRenderer.invoke('shell:open-logs'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  toggleFullscreen: () => ipcRenderer.invoke('win:toggle-fullscreen'),
  setFullscreen: (v) => ipcRenderer.invoke('win:set-fullscreen', v),
  onFullscreen: on('win:fullscreen'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  openJson: () => ipcRenderer.invoke('dialog:open-json'),
  tvDisplays: () => ipcRenderer.invoke('tv:displays'),
  tvConfigure: (cfg) => ipcRenderer.invoke('tv:configure', cfg),
  tvActive: () => ipcRenderer.invoke('tv:active'),
  tvSend: (m) => ipcRenderer.send('tv:send', m),
  onTvMsg: on('tv:msg'),
  onTvClosed: on('tv:closed'),
  onDisplaysChanged: on('tv:displays-changed'),
  consoleSend: (m) => ipcRenderer.send('console:send', m),
  onConsoleMsg: on('console:msg'),
  createPortable: (opts) => ipcRenderer.invoke('portable:create', opts),
  onPortableProgress: on('portable:progress'),
  stickRead: (dir) => ipcRenderer.invoke('stick:read', dir),
  stickCreate: (opts) => ipcRenderer.invoke('stick:create', opts),
  stickImport: (src) => ipcRenderer.invoke('stick:import', src),
  onStickProgress: on('stick:progress'),
  updateInfo: () => ipcRenderer.invoke('update:info'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateApply: (tag) => ipcRenderer.invoke('update:apply', tag),
  updateFile: () => ipcRenderer.invoke('update:file'),
  updateRevert: () => ipcRenderer.invoke('update:revert'),
  onUpdateProgress: on('update:progress'),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
});
