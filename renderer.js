// RENDERER: the web page. No Node access, no API key - only what preload exposed.
const answerEl = document.getElementById('answer');
const statusEl = document.getElementById('status');
const timingEl = document.getElementById('timing');
const shotWrap = document.getElementById('shotWrap');
const shotEl = document.getElementById('shot');
const saidEl = document.getElementById('said');
const micBtn = document.getElementById('mic');
let firstMs = 0;
let fullAnswer = '';

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = 'pill' + (cls ? ' ' + cls : '');
}

window.overlay.getInfo().then(i => {
  if (!i.offline) { setStatus('model not installed', 'warn'); return; }
  setStatus(i.ready ? 'ready ✓' : 'warming up…', i.ready ? 'ok' : 'warn');
});

window.overlay.onReady(() => setStatus('ready ✓', 'ok'));

// Render streamed text safely: split on ``` fences into code blocks, **bold** inside prose.
// Everything uses textContent, so model output can never inject HTML.
function render(text) {
  answerEl.textContent = '';
  const parts = text.split('```');
  parts.forEach((seg, i) => {
    if (i % 2 === 1) {                       // inside a code fence
      const nl = seg.indexOf('\n');
      const body = nl >= 0 ? seg.slice(nl + 1) : seg;   // drop the "java" language line
      const pre = document.createElement('pre');
      pre.className = 'code';
      pre.textContent = body.replace(/\s+$/, '');
      answerEl.appendChild(pre);
    } else if (seg.trim()) {                 // normal prose, with **bold**
      const div = document.createElement('div');
      div.className = 'prose';
      seg.split('**').forEach((s, j) => {
        if (j % 2 === 1) { const b = document.createElement('strong'); b.textContent = s; div.appendChild(b); }
        else if (s) div.appendChild(document.createTextNode(s));
      });
      answerEl.appendChild(div);
    }
  });
  answerEl.scrollTop = answerEl.scrollHeight;
}

function note(msg) {
  answerEl.innerHTML = '';
  const d = document.createElement('div');
  d.className = 'prose hint';
  d.textContent = msg;
  answerEl.appendChild(d);
}

window.overlay.onScreenshot(dataUrl => {
  shotEl.src = dataUrl;
  shotWrap.classList.add('show');
});

window.overlay.onStatus(() => { fullAnswer = ''; note('Thinking…'); timingEl.textContent = ''; });

window.overlay.onFirstWord(ms => { firstMs = ms; fullAnswer = ''; });

window.overlay.onChunk(text => { fullAnswer += text; render(fullAnswer); });

window.overlay.onDone(ms => {
  timingEl.textContent = `${(firstMs / 1000).toFixed(1)}s · ${(ms / 1000).toFixed(1)}s`;
});

window.overlay.onError(msg => note('⚠ ' + msg));

// Status notes from the loader ("warming up…", "trying CPU…")
window.overlay.onNote(msg => { if (!fullAnswer) note(msg); timingEl.textContent = msg; });


// ===================== Voice input (offline) =====================
// Record mic -> downsample to 16kHz mono -> send PCM to main (Whisper) -> answer.
let recording = false, mediaRec = null, audioChunks = [], micStream = null;

function setRecordingUI(on) {
  recording = on;
  micBtn.classList.toggle('on', on);
  if (on) { saidEl.classList.remove('show'); setStatus('listening… (click 🎤 to stop)', 'warn'); }
}

async function startRecording() {
  if (recording) return;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    note('⚠ Microphone blocked: ' + e.message + '  (allow mic for desktop apps in Windows Settings → Privacy → Microphone)');
    return;
  }
  audioChunks = [];
  mediaRec = new MediaRecorder(micStream);
  mediaRec.ondataavailable = e => { if (e.data && e.data.size) audioChunks.push(e.data); };
  mediaRec.onstop = handleRecordingStop;
  mediaRec.start();
  setRecordingUI(true);
}

function stopRecording() {
  if (!recording) return;
  setRecordingUI(false);
  try { mediaRec.stop(); } catch {}
}

async function handleRecordingStop() {
  try { micStream.getTracks().forEach(t => t.stop()); } catch {}
  const blob = new Blob(audioChunks, { type: (audioChunks[0] && audioChunks[0].type) || 'audio/webm' });
  if (blob.size < 1200) { note('⚠ No audio captured — try holding the mic on a bit longer.'); return; }
  note('Transcribing…');
  try {
    const buf = await blob.arrayBuffer();
    const ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(buf);
    // resample to 16kHz mono (what Whisper expects)
    const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const src = off.createBufferSource();
    src.buffer = decoded; src.connect(off.destination); src.start();
    const rendered = await off.startRendering();
    const ch = rendered.getChannelData(0);
    const pcm = new Float32Array(ch.length); pcm.set(ch);   // own ArrayBuffer to transfer
    ctx.close();
    await window.overlay.voiceAsk(pcm.buffer);
  } catch (e) {
    note('⚠ ' + e.message);
  }
}

micBtn.addEventListener('click', () => recording ? stopRecording() : startRecording());
window.overlay.onVoiceToggle(() => recording ? stopRecording() : startRecording());
window.overlay.onVoiceTranscript(t => {
  if (t) { saidEl.textContent = '🗣 ' + t; saidEl.classList.add('show'); }
});
