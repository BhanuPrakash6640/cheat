// RENDERER: the web page. No Node access, no API key - only what preload exposed.
const answerEl = document.getElementById('answer');
const timingEl = document.getElementById('timing');
let firstMs = 0;

let infoText = '';
window.overlay.getInfo().then(i => {
  infoText =
    `AI: ${i.offline ? 'offline ' + i.modelName : 'model not installed - double-click download-model'}`;
  document.getElementById('info').textContent = infoText + (i.offline ? (i.ready ? '  ·  ready ✓' : '  ·  warming up…') : '');
});

// Model + OCR finished loading and warming up -> safe to press Ctrl+H for a fast answer
window.overlay.onReady(() => {
  document.getElementById('info').textContent = infoText + '  ·  ready ✓';
});

window.overlay.onScreenshot(dataUrl => {
  document.getElementById('shot').src = dataUrl;
});

window.overlay.onStatus(() => {
  answerEl.textContent = 'Thinking...';
  answerEl.className = 'thinking';
  timingEl.textContent = '';
});

window.overlay.onFirstWord(ms => {
  firstMs = ms;
  answerEl.textContent = '';     // clear "Thinking..." when the first words arrive
  answerEl.className = '';
});

window.overlay.onChunk(text => {
  answerEl.textContent += text;  // textContent, not innerHTML: never render AI output as HTML
  answerEl.scrollTop = answerEl.scrollHeight;
});

window.overlay.onDone(ms => {
  timingEl.textContent = `first words: ${(firstMs / 1000).toFixed(1)}s | full answer: ${(ms / 1000).toFixed(1)}s`;
});

window.overlay.onError(msg => {
  answerEl.textContent = 'Error: ' + msg;
  answerEl.className = '';
});

// Status notes from the safety net ("retrying...", "switching to backup model...")
window.overlay.onNote(msg => {
  if (answerEl.className === 'thinking') answerEl.textContent = msg;
  timingEl.textContent = msg;
});
