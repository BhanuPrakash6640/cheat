// RENDERER: the web page. No Node access, no API key - only what preload exposed.
const answerEl = document.getElementById('answer');
const timingEl = document.getElementById('timing');
let firstMs = 0;

window.overlay.getInfo().then(i => {
  document.getElementById('info').textContent =
    `AI: ${i.mode === 'online' ? 'Gemini' : (i.offline ? 'offline Qwen3.5-4B' : (i.hasKey ? 'Gemini (offline model not installed)' : 'not set up'))}${i.mode !== 'online' && i.offline && i.hasKey ? ' + Gemini backup' : ''}`;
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
