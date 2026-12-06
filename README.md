# mini-overlay

A tiny Cluely-style desktop AI overlay, built from scratch in Electron to learn **how these apps work** and then practise **reverse engineering and hardening** them.

Press a hotkey, it screenshots your screen, sends it to Gemini, and streams the answer into a floating overlay that screen-share tools can't capture.

> Learning project. Built to understand the techniques, not to copy any commercial app's code.

## Features
- **Always-on-top transparent overlay**: frameless `BrowserWindow` with `alwaysOnTop`
- **Hidden from screen capture**: `setContentProtection(true)` (Windows/macOS)
- **Global hotkeys**: `Ctrl+H` screenshot + ask AI, `Ctrl+B` show/hide, `Ctrl+Shift+Q` quit
- **Tray icon** near the clock: Show / Hide / Quit
- **Single instance**: launching it again just brings back the existing overlay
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

## Release build & hardening
`npm run dist` builds a Windows release (`dist/mini-overlay-1.0.0-win.zip`) with electron-builder. A post-pack hook (`fuses.js`) flips Electron **fuses**, one-way switches baked into the `.exe`:

| Fuse | Setting | Blocks |
|---|---|---|
| RunAsNode | off | `ELECTRON_RUN_AS_NODE` turning the app into a plain Node shell |
| EnableNodeOptionsEnvironmentVariable | off | code injection via `NODE_OPTIONS` |
| EnableNodeCliInspectArguments | off | attaching a debugger with `--inspect` |
| EnableEmbeddedAsarIntegrityValidation | off* | running a tampered `app.asar` |
| OnlyLoadAppFromAsar | on | swapping in a loose `app/` folder |
| GrantFileProtocolExtraPrivileges | on** | extra powers for `file://` pages |

\* Turned off because this build is made on Linux. The integrity record gets stored as `resources/app.asar`, Windows looks for `resources\app.asar`, and the app refused to start (`FATAL: Failed to find file integrity info`). Found from the Electron log and fixed. Enable it when building on Windows.

\*\* Left on: the UI loads from `file://`, and with this fuse off the transparent window stayed blank, so the app ran invisibly in the background. The app also has a single-instance lock and writes `app-log.txt` next to the `.exe` for debugging.

REA `audit-release-exposure` on the hardened `.exe`: all four Electron fuse checks went from **unknown** to **not observed** (no weakness found). The one remaining low note is the `electron.exe.pdb` path string from Electron's own upstream build, which is harmless. The code inside `app.asar` is still readable (that's how Electron works); the fuses stop it from being **changed or run in unintended ways**.

## Offline AI (no internet, no API key)
`Ctrl+H` works fully offline:

```
screenshot (full res PNG)
   └─▶ OCR: tesseract.js + bundled English model (ocr-data/), ~0.5s, no download
         └─▶ local LLM: Qwen3.5-4B (Apache 2.0), 4-bit Q4_K_M GGUF (~2.7GB)
               run in-process with llama.cpp via node-llama-cpp
               CUDA on NVIDIA GPUs (built for an RTX 3050 4GB), CPU fallback
               thinking budget 0 + streaming → answer starts immediately
```

- **Model sizing:** a 4B model at 4-bit fits in 4GB of VRAM with a 4K context, so the whole model runs on the GPU.
- **Warm start:** OCR and the model load in the background when the app starts, so the first `Ctrl+H` doesn't wait.
- **Router (`aiMode` in config.json):** `auto` (default) = offline first, Gemini as backup · `offline` · `online` = Gemini first, offline as backup when the internet or API is down.
- **Setup:** double-click `download-model.bat` once (resumable download, size-checked). The model is stored in `%APPDATA%\mini-overlay\models`, outside the repo.
- **Limitation:** offline mode reads **text** on screen. Images and diagrams without text need Gemini (vision). Phase 2: LoRA fine-tune on DSA/coding Q&A.

## Reliability: what happens when the AI fails
| Situation | What the app does |
|---|---|
| Model busy / rate-limited (429, 5xx) | waits 1.5s and retries once |
| Still failing, or model removed (404) | switches to backup models (`fallbackModels` in config) |
| No reply for 20s | times out and moves on instead of hanging forever |
| Answer cut off halfway | keeps what arrived and shows "press Ctrl+H to try again" |
| Bad / expired API key | clear "API key problem" message (retrying won't help) |
| No internet | "No internet connection" message |
| All cloud models down | falls back to the built-in offline model |

Status notes ("retrying...", "switching to backup model...") show live in the overlay, and every failure is written to `app-log.txt`. The logic is tested against 8 simulated failure scenarios.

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
Electron 33 · Node.js · llama.cpp (node-llama-cpp, CUDA) · Qwen3.5-4B GGUF · tesseract.js OCR · Gemini API (REST + SSE) · @electron/asar · @electron/fuses · REA
