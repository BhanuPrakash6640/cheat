@echo off
setlocal
cd /d "%~dp0"
set "MODELDIR=%APPDATA%\mini-overlay\models"
set "MODEL=%MODELDIR%\Qwen3.5-4B-Q4_K_M.gguf"
set "URL=https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf"
echo ============================================================
echo  Offline AI model: Qwen3.5-4B (Apache 2.0), 4-bit, about 2.7 GB
echo  Source: huggingface.co/unsloth/Qwen3.5-4B-GGUF
echo  Saved to: %MODELDIR%
echo ============================================================
if exist "%MODEL%" (
  echo Model already downloaded. Nothing to do.
  pause & exit /b 0
)
if not exist "%MODELDIR%" mkdir "%MODELDIR%"
echo Downloading... you can close this window and run it again later - it resumes.
curl -L --fail -C - -o "%MODEL%.part" "%URL%"
if errorlevel 1 (
  echo.
  echo Download stopped. Double-click download-model again to resume.
  pause & exit /b 1
)
for %%A in ("%MODEL%.part") do set "SIZE=%%~zA"
if not "%SIZE%"=="2740937888" (
  echo.
  echo File size is %SIZE% bytes, expected 2740937888. Run download-model again to resume.
  pause & exit /b 1
)
move /y "%MODEL%.part" "%MODEL%" >nul
echo.
echo Done! Restart mini-overlay - it now works fully offline.
pause
