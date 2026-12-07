// MAIN PROCESS: runs Node.js, controls windows + OS stuff
const { app, BrowserWindow, globalShortcut, ipcMain, desktopCapturer, screen, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const localAI = require('./local-ai'); // offline OCR + local LLM
const voiceStt = require('./voice-stt'); // offline Whisper speech-to-text

let win;
let tray; // kept in a variable so it isn't garbage-collected (the icon would vanish)

// ---- Simple log file next to the .exe (or project folder in dev) so problems are visible ----
function logLine(msg) {
  try {
    const dir = app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname;
    fs.appendFileSync(path.join(dir, 'app-log.txt'), `[${new Date().toISOString()}] ${msg}\n`);
  } catch { /* logging must never crash the app */ }
}
process.on('uncaughtException', (e) => logLine('CRASH: ' + (e.stack || e)));
localAI.setLogger(logLine);
voiceStt.setLogger(logLine);

// ---- Config: optional settings in config.json (prompt, answer length, model path) ----
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf-8'));
  } catch {
    return {}; // packaged app has no config.json -> defaults
  }
}

// FIX #1 (REA: 0 sender-validation checks): only answer IPC from OUR page.
// Without this, any page loaded into the app could call main-process handlers.
const OUR_PAGE = 'file://' + path.join(__dirname, 'index.html').replace(/\\/g, '/');
function isTrustedSender(event) {
  const url = event.senderFrame && event.senderFrame.url;
  if (!url) return false;
  const clean = decodeURI(url).replace(/\\/g, '/').replace(/^file:\/\/\/?/, 'file:///');
  return clean.toLowerCase() === OUR_PAGE.replace(/^file:\/\/\/?/, 'file:///').toLowerCase();
}

function createWindow() {
  win = new BrowserWindow({
    width: 440,
    height: 500,
    minWidth: 320,
    minHeight: 240,
    x: 40,
    y: 40,
    frame: false,          // no title bar
    transparent: true,     // see-through background
    hasShadow: false,      // we draw our own shadow (transparent window)
    alwaysOnTop: true,     // floats above every app  <-- Cluely trick #1
    skipTaskbar: true,     // hidden from taskbar
    resizable: true,       // drag the edges to resize
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), // the only bridge to the page
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  // Cluely trick #2: hide this window from screen share / screenshots
  win.setContentProtection(true);

  // FIX #3 (hardening): this window may only ever show our own page.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.webContents.on('did-finish-load', () => logLine('page loaded OK'));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => logLine(`PAGE FAILED: ${code} ${desc} ${url}`));
  win.webContents.on('render-process-gone', (_e, d) => logLine('RENDERER GONE: ' + JSON.stringify(d)));
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) logLine('PAGE ERROR: ' + message); });
  win.on('show', () => logLine('window shown'));

  // Allow the page to use the microphone (voice input); deny everything else.
  win.webContents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  win.webContents.session.setPermissionCheckHandler((_wc, perm) => perm === 'media');

  win.loadFile('index.html');
  logLine('window created, loading page...');
}

// ---- Screen capture: returns { preview, ocrPng (sharp image for offline OCR) } ----
async function captureScreen() {
  const { width, height } = screen.getPrimaryDisplay().size;
  const sf = screen.getPrimaryDisplay().scaleFactor || 1;
  // Capture at real pixel size (capped) so small code text stays readable for OCR
  const cap = Math.min(1, 2560 / Math.max(width * sf, height * sf));
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(width * sf * cap), height: Math.round(height * sf * cap) }
  });
  const img = sources[0].thumbnail;
  const sz = img.getSize();
  return {
    preview: img.resize({ width: 400 }).toDataURL(),
    // SPEED: OCR on max 1920px width - still sharp for text, much faster than full 2560px
    ocrPng: (sz.width > 1920 ? img.resize({ width: 1920, quality: 'best' }) : img).toPNG()
  };
}

// ---- The "brain": 100% offline - OCR + local LLM (see local-ai.js). No internet, no API key. ----
async function askAI(shot, onChunk, onNote = () => {}) {
  const cfg = loadConfig();
  const prompt = cfg.prompt || 'Solve this problem in Java: approach, complexity, then code.'; // must match APP_PROMPT in training/build_dataset.py
  return localAI.askLocal({
    baseDir: __dirname,
    userDataDir: app.getPath('userData'),
    cfg,
    jpegBuffer: shot.ocrPng,
    prompt,
    onChunk,
    onNote
  });
}

// Cluely trick #3: global hotkeys work even when another app is focused
function registerShortcuts() {
  // Ctrl/Cmd + B -> show / hide overlay
  globalShortcut.register('CommandOrControl+B', () => {
    win.isVisible() ? win.hide() : win.show();
  });

  // Ctrl/Cmd + Shift + Q -> quit the app completely
  globalShortcut.register('CommandOrControl+Shift+Q', () => {
    logLine('quit via Ctrl+Shift+Q');
    app.quit();
  });

  // Ctrl/Cmd + Shift + V -> toggle voice input (start/stop recording)
  globalShortcut.register('CommandOrControl+Shift+V', () => {
    if (win && !win.isDestroyed()) win.webContents.send('voice-toggle');
  });

  // Ctrl/Cmd + H -> screenshot -> AI -> answer in overlay  (the full Cluely flow)
  let busy = false;
  globalShortcut.register('CommandOrControl+H', async () => {
    if (busy) return;            // ignore extra presses while an answer is coming in
    busy = true;
    const t0 = Date.now();
    try {
      const shot = await captureScreen();
      win.webContents.send('screenshot-taken', shot.preview);   // IPC: main -> renderer
      win.webContents.send('ai-status', 'thinking');
      let first = true;
      await askAI(shot, (chunk) => {
        if (first) { win.webContents.send('ai-first-word', Date.now() - t0); first = false; }
        win.webContents.send('ai-chunk', chunk);
      }, (note) => win.webContents.send('ai-note', note));
      win.webContents.send('ai-done', Date.now() - t0);
    } catch (err) {
      win.webContents.send('ai-error', err.message);
    } finally {
      busy = false;
    }
  });
}

// ---- Icon near the clock (system tray) with Show / Hide / Quit ----
function createTray() {
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.setToolTip('mini-overlay  (Ctrl+B show/hide, Ctrl+Shift+Q quit)');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show overlay', click: () => win.show() },
      { label: 'Hide overlay', click: () => win.hide() },
      { type: 'separator' },
      { label: 'Quit mini-overlay', click: () => app.quit() }
    ]));
    tray.on('click', () => (win.isVisible() ? win.hide() : win.show()));
  } catch (e) {
    logLine('tray failed: ' + e.message);
  }
}

// IPC: renderer -> main (page asks main process to do something)
ipcMain.handle('get-info', (event) => {
  // validate the sender frame right here, so it's visible to reviewers (and REA)
  if (!event.senderFrame || !isTrustedSender(event) || event.sender !== win.webContents) {
    throw new Error('Blocked IPC from untrusted sender');
  }
  return {
    platform: process.platform,
    electron: process.versions.electron,
    offline: localAI.isModelInstalled(app.getPath('userData'), loadConfig()),
    modelName: localAI.modelName(app.getPath('userData'), loadConfig()),
    ready: localAI.isReady()
  };
});

// Voice input: renderer sends 16kHz mono PCM -> transcribe offline -> answer with the local model.
ipcMain.handle('voice-ask', async (event, audioBuf) => {
  if (!event.senderFrame || !isTrustedSender(event) || event.sender !== win.webContents) {
    throw new Error('Blocked IPC from untrusted sender');
  }
  const cfg = loadConfig();
  const userData = app.getPath('userData');
  try {
    win.webContents.send('ai-status', 'thinking');
    win.webContents.send('ai-note', 'Transcribing (offline)…');
    const text = await voiceStt.transcribe(new Float32Array(audioBuf), userData, cfg);
    win.webContents.send('voice-transcript', text);
    logLine('voice heard: ' + JSON.stringify(text).slice(0, 160));
    if (!text) { win.webContents.send('ai-error', "Didn't catch that — try again."); return; }
    const t0 = Date.now(); let first = true;
    await localAI.askLocalText({
      userDataDir: userData, cfg, question: text,
      onChunk: (c) => { if (first) { win.webContents.send('ai-first-word', Date.now() - t0); first = false; } win.webContents.send('ai-chunk', c); },
      onNote: (n) => win.webContents.send('ai-note', n)
    });
    win.webContents.send('ai-done', Date.now() - t0);
  } catch (e) {
    logLine('voice-ask error: ' + (e.stack || e.message));
    win.webContents.send('ai-error', e.message);
  }
});

// GPU pinning for the packaged .exe: llama.cpp only sees env vars that exist when the process starts,
// so if a GPU choice is saved but wasn't in our startup environment, relaunch once with it set.
(() => {
  try {
    const g = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'gpu.json'), 'utf-8'));
    if (app.isPackaged && g.vkDevice !== undefined && !g.pinFailed && process.env.GGML_VK_VISIBLE_DEVICES === undefined) {
      process.env.GGML_VK_VISIBLE_DEVICES = String(g.vkDevice);
      app.relaunch();
      app.exit(0);
    }
  } catch { /* no saved GPU choice yet */ }
})();

// Only ONE copy may run. A second double-click just brings the existing overlay back
// instead of starting another copy (multiple copies fought over hotkeys and froze the PC).
if (!app.requestSingleInstanceLock()) {
  logLine('second copy blocked - showing the existing overlay instead');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { win.show(); win.focus(); }
  });

  app.whenReady().then(() => {
    logLine(`app start (electron ${process.versions.electron}, packaged=${app.isPackaged})`);
    createWindow();
    registerShortcuts();
    createTray();
    localAI.preload(__dirname, app.getPath('userData'), loadConfig(), () => {
      // GPU choice was just saved -> restart once so llama.cpp starts on the NVIDIA GPU only
      logLine('restarting to apply GPU choice');
      app.relaunch();
      app.exit(0);
    }, () => {
      logLine('offline AI ready');
      if (win && !win.isDestroyed()) win.webContents.send('ai-ready');
    }); // warm up offline AI in background
  });
}

app.on('will-quit', () => { globalShortcut.unregisterAll(); localAI.shutdown(); });
app.on('window-all-closed', () => app.quit());
