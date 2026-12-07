// RENDERER: the web page. No Node access, no API key - only what preload exposed.
const answerEl = document.getElementById('answer');
const statusEl = document.getElementById('status');
const timingEl = document.getElementById('timing');
const shotWrap = document.getElementById('shotWrap');
const shotEl = document.getElementById('shot');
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
