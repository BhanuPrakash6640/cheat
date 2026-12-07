@echo off
setlocal
cd /d "%~dp0"
set "EDIR=node_modules\electron"
if exist "%EDIR%\dist\electron.exe" goto start

if not exist "%EDIR%\package.json" call npm install

echo Electron's own unzip step keeps failing silently, so we unzip it ourselves.
set "ZIP="
for /r "%LOCALAPPDATA%\electron\Cache" %%f in (electron-v*-win32-x64.zip) do set "ZIP=%%f"

if not defined ZIP (
  echo No cached zip found - downloading Electron with curl, about 100MB...
  curl -L --fail -o electron.zip https://github.com/electron/electron/releases/download/v33.4.11/electron-v33.4.11-win32-x64.zip
  set "ZIP=%~dp0electron.zip"
)
echo Using: %ZIP%

if exist "%EDIR%\dist" rmdir /s /q "%EDIR%\dist"
mkdir "%EDIR%\dist"
echo Unzipping, please wait...
tar -xf "%ZIP%" -C "%EDIR%\dist"
<nul set /p "=electron.exe" > "%EDIR%\path.txt"

if not exist "%EDIR%\dist\electron.exe" (
  echo.
  echo STILL FAILED - screenshot this window and send it to Claude.
  pause
  exit /b 1
)
echo Electron fixed!

:start
echo.
if not exist "node_modules\node-llama-cpp" goto npminstall
if not exist "node_modules\@huggingface\transformers" goto npminstall
goto deps_ok
:npminstall
echo Installing offline AI packages (LLM + voice) - first time only...
call npm install
:deps_ok
:launch
rem GPU pinning: llama.cpp reads this only at process start, so set it BEFORE launching (saved by the app in gpu.json)
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "try { $g = Get-Content -Raw $env:APPDATA\mini-overlay\gpu.json | ConvertFrom-Json; if ($g.vkDevice -ne $null -and -not $g.pinFailed) { $g.vkDevice } } catch {}"`) do set "GGML_VK_VISIBLE_DEVICES=%%i"
if defined GGML_VK_VISIBLE_DEVICES echo Using GPU device %GGML_VK_VISIBLE_DEVICES% - dedicated NVIDIA GPU
echo.
echo Starting overlay... Ctrl+B show/hide, Ctrl+H screenshot
echo KEEP THIS WINDOW OPEN - closing it closes the overlay.
call npm start
echo.
echo App closed. Press any key to exit.
pause
