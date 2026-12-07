// PRELOAD: runs before the page, exposes a SAFE, limited API to it
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  getInfo: () => ipcRenderer.invoke('get-info'),
  onScreenshot: (cb) => ipcRenderer.on('screenshot-taken', (_e, dataUrl) => cb(dataUrl)),
  onStatus: (cb) => ipcRenderer.on('ai-status', (_e, s) => cb(s)),
  onFirstWord: (cb) => ipcRenderer.on('ai-first-word', (_e, ms) => cb(ms)),
  onChunk: (cb) => ipcRenderer.on('ai-chunk', (_e, text) => cb(text)),
  onDone: (cb) => ipcRenderer.on('ai-done', (_e, ms) => cb(ms)),
  onError: (cb) => ipcRenderer.on('ai-error', (_e, msg) => cb(msg)),
  onNote: (cb) => ipcRenderer.on('ai-note', (_e, msg) => cb(msg)),
  onReady: (cb) => ipcRenderer.on('ai-ready', () => cb()),
  voiceAsk: (buf) => ipcRenderer.invoke('voice-ask', buf),
  onVoiceToggle: (cb) => ipcRenderer.on('voice-toggle', () => cb()),
  onVoiceTranscript: (cb) => ipcRenderer.on('voice-transcript', (_e, t) => cb(t))
});
