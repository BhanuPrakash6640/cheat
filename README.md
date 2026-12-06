# mini-overlay

A tiny Cluely-style desktop AI overlay, built from scratch in Electron to learn **how these apps work** and then practise **reverse engineering and hardening** them.

Press a hotkey, it screenshots your screen, sends it to Gemini, and streams the answer into a floating overlay that screen-share tools can't capture.

> Learning project. Built to understand the techniques, not to copy any commercial app's code.

## Features
- **Always-on-top transparent overlay**: frameless `BrowserWindow` with `alwaysOnTop`
- **Hidden from screen capture**: `setContentProtection(true)` (Windows/macOS)
- **Global hotkeys**: `Ctrl+H` screenshot + ask AI, `Ctrl+B` show/hide
- **Streaming AI answers**: Gemini `streamGenerateContent` over SSE, so words appear as they're generated
- **Live timing**: shows time to first words and to the full answer
- **Mock mode**: the full pipeline works with no API key

## Architecture
```
Ctrl+H ─▶ main.js (main process)
            ├─ desktopCapturer → screenshot (JPEG, max 1024px)
            ├─ askAI() → Gemini API (key only ever lives here)
            └─ IPC: screenshot-taken / ai-status / ai-chunk / ai-done
                    │
           preload.js (contextBridge, 7 safe functions)
                    │
           renderer.js + index.html (UI, no Node access, no key)
```

## What I learned: reverse engineering & security
1. **Packed & unpacked** the app like a real release (`pack.js` / `unpack.js` → `app.asar`).
2. **Minified** the code with esbuild and reversed it again by tracing strings and Electron API names.
3. **Analysed it with [REA](https://github.com/morluto/rea)** (`analyze-javascript-application`, `audit-release-exposure`) and fixed what it found:

| Finding | Fix |
|---|---|
| Everything inside `.asar` is readable, including `config.json` | API key is never packed. Read from env var or `%APPDATA%\mini-overlay\gemini-key.txt` |
| IPC handler had no sender validation | `get-info` only answers our own window and page |
| Window could navigate / open popups | `will-navigate` blocked, `setWindowOpenHandler` → deny |

Lesson: **anything shipped inside a desktop app is public.** Secrets belong on a server or in per-user storage.

## Performance tuning
Answers were slow at first, so I:
- switched to `gemini-3.1-flash-lite` with `thinkingLevel: minimal`
- streamed the response (SSE) instead of waiting for the full JSON
- shrank the screenshot (1024px, JPEG 70) and capped output tokens

## Run it (Windows)
1. Install [Node.js](https://nodejs.org).
2. Double-click `run.bat`. It installs dependencies, repairs a broken Electron download if needed, and starts the app.
3. Paste a free Gemini key from [Google AI Studio](https://aistudio.google.com) when asked, or press Enter for mock mode. Choose **Y** to remember it.

`forget-key.bat` deletes the saved key. Settings (model, prompt, thinking level) are in `config.json`. **Never put a real key in config.json.**

Other platforms: `npm install && npm start`.

## Stack
Electron 33 · Node.js · Gemini API (REST + SSE) · @electron/asar · REA
