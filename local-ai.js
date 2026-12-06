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
  ocrWorker = await createWorker('eng', 1, {
    langPath: path.join(baseDir, 'ocr-data'),   // bundled eng.traineddata.gz -> no download
    cachePath: path.join(require('os').tmpdir(), 'mini-overlay-ocr'),
    gzip: true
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
    const { getLlama, LlamaChatSession } = await import('node-llama-cpp'); // ESM-only package
    // SPEED: force CUDA (NVIDIA) first. "auto" picked Vulkan, which can land on the slow Intel iGPU.
    // build: 'never' = only use prebuilt binaries, never try to compile llama.cpp on the user's PC.
    let llama;
    const order = cfg.localGpu ? [cfg.localGpu] : ['cuda', 'vulkan', false];
    for (const gpu of order) {
      try {
        llama = await getLlama({ gpu, build: 'never' });
        break;
      } catch (e) {
        log(`GPU backend "${gpu}" unavailable: ${e.message}`);
      }
    }
    if (!llama) throw new Error('No working llama.cpp backend (CUDA/Vulkan/CPU) found');
    try {
      const names = await llama.getGpuDeviceNames();
      const v = await llama.getVramState();
      log(`backend: ${llama.gpu || 'cpu'} | devices: ${names.join(', ') || 'none'} | VRAM free ${(v.free / 1e9).toFixed(1)}GB of ${(v.total / 1e9).toFixed(1)}GB`);
    } catch {}
    const model = await llama.loadModel({
      modelPath: modelPath(userDataDir, cfg),
      gpuLayers: 'auto'                                            // as many layers as fit in VRAM
    });
    const context = await model.createContext({ contextSize: { max: cfg.localContextSize || 4096 } });
    const session = new LlamaChatSession({
      contextSequence: context.getSequence(),
      // MUST match SYSTEM_PROMPT in training/build_dataset.py (the fine-tuned model was trained on it)
      systemPrompt: "You are a DSA interview assistant. You receive text read from the user's screen by OCR (it may contain small OCR mistakes). Solve the problem shown in Java. Answer in this format: the approach in 1-3 short sentences, then time and space complexity, then clean Java code. Keep it short."
    });
    llm = { llama, model, context, session };
    log(`model file: ${path.basename(modelPath(userDataDir, cfg))}`);
    log(`local model loaded in ${Date.now() - t0}ms (gpu: ${llama.gpu || 'cpu'}, layers on GPU: ${model.gpuLayers})`);
    return llm;
  })();
  try { return await loadingPromise; } finally { loadingPromise = null; }
}

// Start loading in the background so the first Ctrl+H is fast
function preload(baseDir, userDataDir, cfg) {
  if (!isModelInstalled(userDataDir, cfg)) return;
  getOcrWorker(baseDir).catch(e => log('OCR preload failed: ' + e.message));
  loadModel(userDataDir, cfg).catch(e => log('model preload failed: ' + e.message));
}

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

  if (!llm) onNote('Loading offline model (first time only)...');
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

async function shutdown() {
  try { if (ocrWorker) await ocrWorker.terminate(); } catch {}
  try { if (llm) await llm.model.dispose(); } catch {}
}

module.exports = { askLocal, preload, isModelInstalled, modelPath, modelName, setLogger, shutdown, MODEL_FILE, ocr };
