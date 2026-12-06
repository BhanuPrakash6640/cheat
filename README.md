# mini-overlay

A tiny Cluely-style desktop AI overlay, built from scratch in Electron to learn **how these apps work** and then practise **reverse engineering and hardening** them.

Press a hotkey: it screenshots your screen, reads it with offline OCR, and a **local LLM running on your own GPU** streams the answer into a floating overlay that screen-share tools can't capture. **100% offline: no internet, no API keys, no cloud.**

> Learning project. Built to understand the techniques, not to copy any commercial app's code.

## Features
- **Always-on-top transparent overlay**: frameless `BrowserWindow` with `alwaysOnTop`
- **Hidden from screen capture**: `setContentProtection(true)` (Windows/macOS)
- **Global hotkeys**: `Ctrl+H` screenshot + ask AI, `Ctrl+B` show/hide, `Ctrl+Shift+Q` quit
- **Tray icon** near the clock: Show / Hide / Quit
- **Single instance**: launching it again just brings back the existing overlay
- **Offline AI**: tesseract.js OCR + Qwen3.5-4B via llama.cpp (CUDA), streamed word by word
- **Live timing**: shows time to first words and to the full answer

## Architecture
```
Ctrl+H ─▶ main.js (main process)
            ├─ desktopCapturer → screenshot (PNG, max 1920px)
            ├─ local-ai.js → OCR → local LLM (all on this PC)
            └─ IPC: screenshot-taken / ai-status / ai-chunk / ai-done
                    │
           preload.js (contextBridge, safe functions only)
                    │
           renderer.js + index.html (UI, no Node access)
```

## What I learned: reverse engineering & security
1. **Packed & unpacked** the app like a real release (`pack.js` / `unpack.js` → `app.asar`).
2. **Minified** the code with esbuild and reversed it again by tracing strings and Electron API names.
3. **Analysed it with [REA](https://github.com/morluto/rea)** (`analyze-javascript-application`, `audit-release-exposure`) and fixed what it found:

| Finding | Fix |
|---|---|
| Everything inside `.asar` is readable, including `config.json` | nothing secret is ever packed (the app went fully offline, so there are no API keys at all) |
| IPC handler had no sender validation | `get-info` only answers our own window and page |
| Window could navigate / open popups | `will-navigate` blocked, `setWindowOpenHandler` → deny |

Lesson: **anything shipped inside a desktop app is public.** Secrets belong on a server or in per-user storage.

## Release build & hardening
`npm run dist` builds a Windows release (`dist/mini-overlay-1.0.0-win.zip`, ~170MB with the offline AI engine) with electron-builder. Native llama.cpp binaries, the OCR worker and the language data are `asarUnpack`ed, because worker threads and native addons need real files. llama.cpp sources, CUDA builds and stray local builds are excluded (they were ~500MB of dead weight). A post-pack hook (`fuses.js`) flips Electron **fuses**, one-way switches baked into the `.exe`:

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
- **Measured on an RTX 3050 Laptop (4GB), Vulkan:** first token ~0.5s, **34–40 tokens/s**; OCR 0.8–2s depending on how much text is on screen; model warm-up ~9s in the background at app start.
- **Warm start:** OCR and the model load in the background when the app starts, so the first `Ctrl+H` doesn't wait.
- **GPU pinning:** on laptops with Intel + NVIDIA graphics, Vulkan split the model across both GPUs, so the slow iGPU held everything back. The app detects the dedicated GPU, sets llama.cpp's `GGML_VK_VISIBLE_DEVICES`, restarts once, and remembers the choice (`%APPDATA%\\mini-overlay\\gpu.json`).
- **Speed:** CUDA is tried first (Vulkan/CPU as fallbacks; a failed CUDA check is remembered), OCR runs on at most 1920px, answers are capped at 350 tokens. Timing (first token, tokens/s) and the GPU used are logged to `app-log.txt`.
- **Setup:** double-click `download-model.bat` once (resumable download, size-checked). The model is stored in `%APPDATA%\mini-overlay\models`, outside the repo.
- **Limitation:** the app reads **text** on screen, so images and diagrams with no text aren't understood.
- **DSA fine-tune:** LoRA-tuned on ~2.5k DSA problems to answer in Java as approach → complexity → code, evaluated before vs after on held-out problems. See [`training/`](training/README.md).

## Run it (Windows)
1. Install [Node.js](https://nodejs.org).
2. Double-click `run.bat`. It installs dependencies, repairs a broken Electron download if needed, and starts the app.
3. Double-click `download-model.bat` once to get the offline model (~2.7GB, resumable).
4. `Ctrl+H` to ask, `Ctrl+B` to show/hide, `Ctrl+Shift+Q` to quit. If it's ever stuck, run `stop-overlay.bat`.

Settings (prompt, answer length, custom model path) are in `config.json`.

Other platforms: `npm install && npm start`.

## Stack
Electron 33 · Node.js · llama.cpp (node-llama-cpp, CUDA) · Qwen3.5-4B GGUF · Unsloth LoRA fine-tune · tesseract.js OCR · @electron/asar · @electron/fuses · REA
