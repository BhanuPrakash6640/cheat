// local-ai.js - fully OFFLINE answers: OCR (tesseract.js) + local LLM (llama.cpp via node-llama-cpp)
// No internet, no API key. The model runs on your GPU (CUDA) if available, otherwise CPU.
const path = require('path');
const fs = require('fs');

const MODEL_FILE = 'Qwen3.5-4B-Q4_K_M.gguf';                       // base model (download-model.bat)
const FINETUNED_FILE = 'mini-overlay-dsa-java-Q4_K_M.gguf';         // your DSA fine-tune (training/), used if present

let ocrWorker = null;      // tesseract worker, created once and reused
let llm = null;            // { llama, model, context, session }
let loadingPromise = null; // so two Ctrl+H presses don't load the model twice
let log = () => {};
// Captured at startup: on Windows the C runtime only sees env vars that existed when the process STARTED,
// so setting process.env later has no effect on llama.cpp. We need it set before launch (run.bat / relaunch).
const VK_AT_START = process.env.GGML_VK_VISIBLE_DEVICES;

function setLogger(fn) { log = fn; }

// Where the model lives: %APPDATA%\mini-overlay\models\  (or a custom path from config)
function modelPath(userDataDir, cfg = {}) {
  if (cfg.localModelPath) return cfg.localModelPath;
  const tuned = path.join(userDataDir, 'models', FINETUNED_FILE);
  if (fs.existsSync(tuned)) return tuned;
  return path.join(userDataDir, 'models', MODEL_FILE);
}

function modelName(userDataDir, cfg) {
  return path.basename(modelPath(userDataDir, cfg)) === FINETUNED_FILE ? 'Qwen3.5-4B DSA fine-tune' : 'Qwen3.5-4B';
}

function isModelInstalled(userDataDir, cfg) {
  try { return fs.statSync(modelPath(userDataDir, cfg)).size > 100 * 1024 * 1024; } catch { return false; }
}

// ---------- 1) OCR: screenshot -> text ----------
async function getOcrWorker(baseDir) {
  if (ocrWorker) return ocrWorker;
  const { createWorker } = require('tesseract.js');
  // In the packaged .exe the app lives in app.asar, but the OCR worker thread needs real files,
  // so node_modules + ocr-data are unpacked to app.asar.unpacked (see "asarUnpack" in package.json).
  const unpacked = baseDir.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  const root = fs.existsSync(unpacked) ? unpacked : baseDir;
  const workerScript = path.join(root, 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js');
  ocrWorker = await createWorker('eng', 1, {
    langPath: path.join(root, 'ocr-data'),   // bundled eng.traineddata.gz -> no download
    cachePath: path.join(require('os').tmpdir(), 'mini-overlay-ocr'),
    gzip: true,
    ...(fs.existsSync(workerScript) ? { workerPath: workerScript } : {})
  });
  return ocrWorker;
}

async function ocr(baseDir, jpegBuffer) {
  const worker = await getOcrWorker(baseDir);
  const t0 = Date.now();
  const { data } = await worker.recognize(jpegBuffer);
  log(`OCR recognize ${Date.now() - t0}ms`);
  // Clean up: drop empty lines and lines that are mostly OCR noise
  return data.text
    .split('\n')
    .map(l => l.trimEnd())
    .filter(l => l.trim().length > 1 && /[a-zA-Z0-9]/.test(l))
    .join('\n')
    .slice(0, 6000); // keep the prompt small enough for a 4B model
}

// ---------- 2) Local LLM ----------
async function loadModel(userDataDir, cfg = {}) {
  if (llm) return llm;
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    const t0 = Date.now();
    // ---- GPU selection, remembered in %APPDATA%\mini-overlay\gpu.json ----
    // Laptops have 2 GPUs (Intel iGPU + NVIDIA). Vulkan used BOTH and split the model onto the slow
    // Intel one. llama.cpp reads GGML_VK_VISIBLE_DEVICES at startup, so we pin it to the NVIDIA card.
    const gpuFile = path.join(userDataDir, 'gpu.json');
    let gpuCfg = {};
    try { gpuCfg = JSON.parse(fs.readFileSync(gpuFile, 'utf-8')); } catch {}
    const saveGpu = () => { try { fs.writeFileSync(gpuFile, JSON.stringify(gpuCfg, null, 2)); } catch {} };

    const { getLlama, LlamaChatSession } = await import('node-llama-cpp'); // ESM-only package
    // build: 'never' = only use prebuilt binaries, never try to compile llama.cpp on the user's PC.
    let llama;
    const order = cfg.localGpu ? [cfg.localGpu] : (gpuCfg.cudaWorks === false ? ['vulkan', false] : ['cuda', 'vulkan', false]);
    for (const gpu of order) {
      try {
        llama = await getLlama({ gpu, build: 'never' });
        if (gpu === 'cuda') gpuCfg.cudaWorks = true;
        break;
      } catch (e) {
        log(`GPU backend "${gpu}" unavailable: ${e.message}`);
        if (gpu === 'cuda') { gpuCfg.cudaWorks = false; saveGpu(); } // don't waste time on it next start
      }
    }
    if (!llama) throw new Error('No working llama.cpp backend (CUDA/Vulkan/CPU) found');

    let names = [];
    try {
      names = await llama.getGpuDeviceNames();
      const v = await llama.getVramState();
      log(`backend: ${llama.gpu || 'cpu'} | devices: ${names.join(', ') || 'none'} | VRAM free ${(v.free / 1e9).toFixed(1)}GB of ${(v.total / 1e9).toFixed(1)}GB`);
    } catch {}

    // Vulkan sees several GPUs incl. a dedicated NVIDIA/AMD one -> pin to it.
    // The setting must exist BEFORE the process starts, so we set it and relaunch (the new process inherits it).
    if (llama.gpu === 'vulkan' && names.length > 1) {
      const idx = names.findIndex(n => /nvidia|geforce|rtx|gtx|radeon rx/i.test(n));
      if (idx >= 0 && VK_AT_START === undefined && !gpuCfg.pinFailed) {
        gpuCfg.vkDevice = idx; saveGpu();
        process.env.GGML_VK_VISIBLE_DEVICES = String(idx); // inherited by the relaunched process
        log(`pinning Vulkan to "${names[idx]}" (device ${idx}) - restarting once`);
        const err = new Error('RESTART_FOR_GPU'); err.restart = true; throw err;
      }
      if (VK_AT_START !== undefined) {
        // started WITH the setting but still sees several GPUs -> this build ignores it; stop trying
        log(`GGML_VK_VISIBLE_DEVICES=${VK_AT_START} had no effect - giving up on pinning`);
        gpuCfg.pinFailed = true; saveGpu();
      }
    }
    if (llama.gpu === 'vulkan' && gpuCfg.vkDevice !== undefined && names.length && !names.some(n => /nvidia|geforce|rtx|gtx|radeon rx/i.test(n))) {
      // wrong index guessed -> forget it so the next start detects again
      log(`device ${gpuCfg.vkDevice} is not the dedicated GPU (${names.join(', ')}) - resetting GPU choice`);
      delete gpuCfg.vkDevice; saveGpu();
    }
    // ---- VRAM-robust load: on a 4GB GPU the model + KV cache barely fit, so if another app
    // (browser, game) is using VRAM, "all layers on GPU" fails. Step down until something loads. ----
    const mPath = modelPath(userDataDir, cfg);
    const ladder = [
      { gpuLayers: 'auto', ctx: cfg.localContextSize || 4096 },
      { gpuLayers: 24, ctx: 2048 },   // leave headroom for the KV cache
      { gpuLayers: 16, ctx: 2048 },
      { gpuLayers: 8,  ctx: 1536 },
      { gpuLayers: 0,  ctx: 2048 }    // pure CPU - slow but always works
    ];
    let model, context;
    for (let i = 0; i < ladder.length; i++) {
      const step = ladder[i];
      try {
        model = await llama.loadModel({ modelPath: mPath, gpuLayers: step.gpuLayers });
        context = await model.createContext({ contextSize: { max: step.ctx } });
        if (i > 0) log(`loaded on step ${i}: ${step.gpuLayers} GPU layers, ctx ${step.ctx}`);
        break;
      } catch (e) {
        const vram = /vram|out of memory|too large|cudaMalloc|ggml_vk|allocat/i.test(e.message);
        log(`load step ${i} (gpuLayers ${step.gpuLayers}, ctx ${step.ctx}) failed: ${e.message}`);
        try { if (context) await context.dispose(); } catch {}
        try { if (model) await model.dispose(); } catch {}
        model = context = undefined;
        if (!vram || i === ladder.length - 1) throw e; // not a memory problem, or we're out of fallbacks
      }
    }
    const session = new LlamaChatSession({
      contextSequence: context.getSequence(),
      // MUST match SYSTEM_PROMPT in training/build_dataset.py (the fine-tuned model was trained on it)
      systemPrompt: "You are a DSA interview assistant. You receive text read from the user's screen by OCR (it may contain small OCR mistakes). Solve the problem shown in Java. Answer in this format: the approach in 1-3 short sentences, then time and space complexity, then clean Java code. Keep it short."
    });
    // WARM-UP: the first generation on a GPU compiles shaders and fills caches (took ~29s on the first
    // question in the packaged app). Do it now, in the background, with a 1-token dummy prompt.
    try {
      const w0 = Date.now();
      await session.prompt('Say OK.', { maxTokens: 1, budgets: { thoughtTokens: 0 } });
      session.resetChatHistory();
      log(`warm-up done in ${Date.now() - w0}ms`);
    } catch (e) { log('warm-up failed (not fatal): ' + e.message); }

    llm = { llama, model, context, session };
    log(`model file: ${path.basename(modelPath(userDataDir, cfg))}`);
    log(`local model loaded in ${Date.now() - t0}ms (gpu: ${llama.gpu || 'cpu'}, layers on GPU: ${model.gpuLayers})`);
    return llm;
  })();
  try { return await loadingPromise; } finally { loadingPromise = null; }
}

// Start loading in the background so the first Ctrl+H is fast
function preload(baseDir, userDataDir, cfg, onRestartNeeded = () => {}, onReady = () => {}) {
  if (!isModelInstalled(userDataDir, cfg)) return;
  Promise.all([getOcrWorker(baseDir), loadModel(userDataDir, cfg)])
    .then(() => onReady())
    .catch(e => {
      if (e.restart) return onRestartNeeded();
      log('preload failed: ' + e.message);
    });
}

function isReady() { return !!llm && !!ocrWorker; }

// ---------- 3) Full offline pipeline ----------
async function askLocal({ baseDir, userDataDir, cfg, jpegBuffer, prompt, onChunk, onNote }) {
  if (!isModelInstalled(userDataDir, cfg)) {
    throw new Error('Offline model not installed. Double-click download-model in the project folder.');
  }
  onNote('Reading screen (offline OCR)...');
  const t0 = Date.now();
  const text = await ocr(baseDir, jpegBuffer);
  log(`OCR ${Date.now() - t0}ms, ${text.length} chars`);
  if (!text.trim()) {
    onChunk('[offline] No readable text found on screen. The offline model reads text only - open the question/code you want help with and press Ctrl+H again.');
    return;
  }

  if (!llm) onNote('Warming up the offline model (only right after start)...');
  const { session } = await loadModel(userDataDir, cfg);
  session.resetChatHistory(); // each Ctrl+H is a fresh question

  onNote('Thinking offline...');
  const g0 = Date.now();
  let firstMs = 0, chunks = 0;
  await session.prompt(`Screen text:\n"""\n${text}\n"""\n\n${prompt}`, {
    maxTokens: cfg.localMaxTokens || 350,
    temperature: 0.3,
    budgets: { thoughtTokens: 0 },   // no hidden "thinking" -> answers start immediately
    onTextChunk: (t) => { if (!chunks++) firstMs = Date.now() - g0; onChunk(t); }
  });
  const total = (Date.now() - g0) / 1000;
  log(`LLM: first token ${firstMs}ms, ${chunks} chunks in ${total.toFixed(1)}s (~${(chunks / Math.max(total - firstMs / 1000, 0.01)).toFixed(1)} tok/s)`);
}

// Answer a typed/spoken question directly (no screenshot/OCR) - used by voice input.
async function askLocalText({ userDataDir, cfg, question, onChunk, onNote = () => {} }) {
  if (!isModelInstalled(userDataDir, cfg)) {
    throw new Error('Offline model not installed. Double-click download-model in the project folder.');
  }
  if (!llm) onNote('Warming up the offline model (only right after start)...');
  const { session } = await loadModel(userDataDir, cfg);
  session.resetChatHistory();
  onNote('Thinking offline...');
  const g0 = Date.now();
  let firstMs = 0, chunks = 0;
  await session.prompt(question, {
    maxTokens: cfg.localMaxTokens || 350,
    temperature: 0.3,
    budgets: { thoughtTokens: 0 },
    onTextChunk: (t) => { if (!chunks++) firstMs = Date.now() - g0; onChunk(t); }
  });
  log(`LLM(voice): first token ${firstMs}ms, ${chunks} chunks in ${((Date.now() - g0) / 1000).toFixed(1)}s`);
}

async function shutdown() {
  try { if (ocrWorker) await ocrWorker.terminate(); } catch {}
  try { if (llm) await llm.model.dispose(); } catch {}
}

module.exports = { askLocal, askLocalText, preload, isReady, isModelInstalled, modelPath, modelName, setLogger, shutdown, MODEL_FILE, ocr };
