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
if not exist "node_modules\node-llama-cpp" (
  echo Installing offline AI packages - first time only, about 400 MB...
  call npm install
)
set "KEYFILE=%APPDATA%\mini-overlay\gemini-key.txt"
if defined GEMINI_API_KEY goto launch
if exist "%KEYFILE%" (
  echo Using your saved Gemini key. To remove it, double-click forget-key.
  goto launch
)
findstr /c:"PASTE_YOUR_KEY_HERE" config.json >nul 2>&1
if errorlevel 1 goto launch
echo No Gemini key saved yet.
set /p "GEMINI_API_KEY=Paste your Gemini API key here (right-click to paste), or just press Enter for mock mode: "
if not defined GEMINI_API_KEY goto launch
set /p "SAVEKEY=Save this key so you never have to paste it again? (Y/N): "
if /i not "%SAVEKEY%"=="Y" (
  echo OK - key used for this run only.
  goto launch
)
if not exist "%APPDATA%\mini-overlay" mkdir "%APPDATA%\mini-overlay"
<nul set /p "=%GEMINI_API_KEY%" > "%KEYFILE%"
echo Saved to %KEYFILE% (outside the project folder, never packed into the app).
:launch
echo.
echo Starting overlay... Ctrl+B show/hide, Ctrl+H screenshot
echo KEEP THIS WINDOW OPEN - closing it closes the overlay.
call npm start
echo.
echo App closed. Press any key to exit.
pause
