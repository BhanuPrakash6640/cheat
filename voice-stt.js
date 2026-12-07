// voice-stt.js - offline speech-to-text using Whisper (transformers.js) in the MAIN process.
// The renderer captures the microphone and sends 16kHz mono PCM; we transcribe it here.
// First use downloads ~40MB to %APPDATA%\mini-overlay\whisper-cache, then it's fully offline.
const path = require('path');

let asr = null, loading = null, log = () => {};
function setLogger(fn) { log = fn; }

async function getAsr(userDataDir, cfg = {}) {
  if (asr) return asr;
  if (loading) return loading;
  loading = (async () => {
    const t0 = Date.now();
    const tf = await import('@huggingface/transformers');   // ESM-only
    tf.env.cacheDir = path.join(userDataDir, 'whisper-cache'); // cached -> offline after first run
    tf.env.allowRemoteModels = true;                          // first run downloads, then cache is used
    const model = cfg.whisperModel || 'Xenova/whisper-tiny.en';
    log(`loading whisper: ${model} (first time downloads ~40MB)`);
    asr = await tf.pipeline('automatic-speech-recognition', model);
    log(`whisper ready in ${Date.now() - t0}ms`);
    return asr;
  })();
  try { return await loading; } finally { loading = null; }
}

// float32: mono audio samples at 16kHz. Returns recognized text.
async function transcribe(float32, userDataDir, cfg = {}) {
  const pipe = await getAsr(userDataDir, cfg);
  const out = await pipe(float32, { language: 'english', task: 'transcribe', chunk_length_s: 30 });
  return (out && out.text ? out.text : '').trim();
}

module.exports = { transcribe, getAsr, setLogger };
