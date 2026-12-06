// MAIN PROCESS: runs Node.js, controls windows + OS stuff
const { app, BrowserWindow, globalShortcut, ipcMain, desktopCapturer, screen, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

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

// ---- Config (your API key lives ONLY here, in the main process) ----
// FIX #2 (REA: extractable payload): the key is NEVER packed into app.asar.
//   1st choice: GEMINI_API_KEY environment variable
//   2nd choice: config.json next to the project while developing (excluded by pack.js)
function loadConfig() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf-8'));
  } catch { /* no config file -> mock mode */ }
  // Saved key (written by run.bat when you choose "save"): %APPDATA%\mini-overlay\gemini-key.txt
  // It lives OUTSIDE the project, so it never gets packed or shared by accident.
  try {
    const saved = fs.readFileSync(path.join(app.getPath('userData'), 'gemini-key.txt'), 'utf-8').trim();
    if (saved) cfg.geminiApiKey = saved;
  } catch { /* not saved yet */ }
  if (process.env.GEMINI_API_KEY) cfg.geminiApiKey = process.env.GEMINI_API_KEY.trim();
  return cfg;
}

function hasRealKey() {
  const k = loadConfig().geminiApiKey;
  return !!(k && !k.startsWith('PASTE'));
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
    width: 460,
    height: 420,
    x: 40,
    y: 40,
    frame: false,          // no title bar
    transparent: true,     // see-through background
    alwaysOnTop: true,     // floats above every app  <-- Cluely trick #1
    skipTaskbar: true,     // hidden from taskbar
    resizable: false,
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

  win.loadFile('index.html');
  logLine('window created, loading page...');
}

// ---- Screen capture: returns { preview, base64 } ----
async function captureScreen() {
  const { width, height } = screen.getPrimaryDisplay().size;
  // SPEED: long edge capped at 1024px - plenty for reading text, much less to upload
  const scale = Math.min(1, 1024 / Math.max(width, height));
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) }
  });
  const img = sources[0].thumbnail;
  return {
    preview: img.resize({ width: 400 }).toDataURL(),
    base64: img.toJPEG(70).toString('base64')
  };
}

// ---- The "brain": Gemini with timeouts, retries and backup models ----
// If one model fails (down, rate-limited, slow) we retry, then try the next model.
// If ALL cloud models fail and you've set up Ollama, it answers offline as a last resort.

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// One streaming call to one Gemini model. Throws an Error with .status / .partial on failure.
async function callGemini(model, key, prompt, base64Jpeg, generationConfig, onChunk) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
  const controller = new AbortController();
  // Timeout: if no data arrives for 20s, give up on this attempt
  let timer = setTimeout(() => controller.abort(), 20000);
  const resetTimer = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), 20000); };
  let gotText = false;

  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [
          { inline_data: { mime_type: 'image/jpeg', data: base64Jpeg } },
          { text: prompt }
        ] }],
        generationConfig
      })
    });

    if (!res.ok) {
      const text = await res.text();
      let msg = `HTTP ${res.status}`;
      try { msg = JSON.parse(text).error.message; } catch {}
      const err = new Error(msg); err.status = res.status; throw err;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      resetTimer();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        try {
          const json = JSON.parse(line.slice(5));
          const parts = json.candidates?.[0]?.content?.parts || [];
          const text = parts.filter(p => !p.thought).map(p => p.text || '').join('');
          if (text) { gotText = true; onChunk(text); }
        } catch { /* ignore partial/odd lines */ }
      }
    }
    if (!gotText) { const err = new Error('empty answer'); err.status = 503; throw err; }
  } catch (e) {
    if (e.name === 'AbortError') { e = new Error('timed out (no reply for 20s)'); e.status = 408; }
    if (e.status === undefined) e.status = 0;   // network error (offline, DNS, etc.)
    e.partial = gotText;                         // did some of the answer already arrive?
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Last-resort offline answer from a local Ollama vision model (only if configured)
async function callOllama(cfg, prompt, base64Jpeg, onChunk) {
  const base = cfg.ollamaUrl || 'http://localhost:11434';
  const res = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: cfg.ollamaModel, prompt, images: [base64Jpeg], stream: true })
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      try { const j = JSON.parse(line); if (j.response) onChunk(j.response); } catch {}
    }
  }
}

// onChunk(text): answer text as it streams.  onNote(text): status lines like "retrying...".
async function askAI(base64Jpeg, onChunk, onNote = () => {}) {
  const cfg = loadConfig();
  const key = cfg.geminiApiKey;
  const prompt = cfg.prompt || 'Briefly describe what is on this screen and help with any question or problem visible. Keep it short.';

  if (!key || key.startsWith('PASTE')) {
    if (cfg.ollamaModel) { onNote('No Gemini key - using offline Ollama'); return callOllama(cfg, prompt, base64Jpeg, onChunk); }
    await sleep(600);
    onChunk('[MOCK MODE] No API key yet - restart with run and paste your key.');
    return;
  }

  const primary = cfg.model || 'gemini-3.1-flash-lite';
  const backups = cfg.fallbackModels || ['gemini-3.6-flash', 'gemini-3.5-flash'];
  const models = [primary, ...backups.filter(m => m !== primary)];

  const generationConfig = { maxOutputTokens: cfg.maxOutputTokens || 500 };
  generationConfig.thinkingConfig = { thinkingLevel: cfg.thinkingLevel || 'minimal' };

  const errors = [];
  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await callGemini(model, key, prompt, base64Jpeg, generationConfig, onChunk);
        if (model !== primary) logLine(`answered by backup model ${model}`);
        return;
      } catch (e) {
        errors.push(`${model}: ${e.message}`);
        logLine(`AI FAIL ${model} attempt ${attempt}: [${e.status}] ${e.message}`);
        // Part of the answer already showed up -> don't restart from scratch, just say it was cut off
        if (e.partial) { onChunk('\n\n[answer cut off - press Ctrl+H to try again]'); return; }
        if (e.status === 400 || e.status === 401 || e.status === 403) {
          // Bad/expired key: switching models won't help
          if (/api key|permission|unauth/i.test(e.message)) throw new Error('API key problem: ' + e.message);
          break; // model-specific 400 (e.g. bad model name) -> try next model
        }
        if (e.status === 404) break;                        // model doesn't exist -> next model
        if (RETRYABLE.has(e.status) || e.status === 0) {    // temporary problem -> wait and retry once
          if (attempt === 1) { onNote(`${model} busy, retrying...`); await sleep(1500); continue; }
        }
        break;
      }
    }
    if (models.indexOf(model) < models.length - 1) onNote('Switching to backup model...');
  }

  if (cfg.ollamaModel) {
    try { onNote('Cloud AI is down - answering offline with Ollama...'); return await callOllama(cfg, prompt, base64Jpeg, onChunk); }
    catch (e) { errors.push('ollama: ' + e.message); }
  }

  const offline = errors.some(x => /fetch failed|ENOTFOUND|network/i.test(x));
  throw new Error(offline
    ? 'No internet connection. Check your Wi-Fi and press Ctrl+H again.'
    : 'AI is unavailable right now (all models failed). Wait a minute and press Ctrl+H again.');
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
      await askAI(shot.base64, (chunk) => {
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
    hasKey: hasRealKey()
  };
});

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
  });
}

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
