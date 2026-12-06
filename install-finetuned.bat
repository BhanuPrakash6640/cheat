@echo off
setlocal
set "SRC=%USERPROFILE%\Downloads\mini-overlay-dsa-java-Q4_K_M.gguf"
set "DST=%APPDATA%\mini-overlay\models"
if not exist "%SRC%" (
  echo Could not find mini-overlay-dsa-java-Q4_K_M.gguf in your Downloads folder.
  echo Download it from the Kaggle notebook's Output tab first.
  pause & exit /b 1
)
if not exist "%DST%" mkdir "%DST%"
echo Moving the fine-tuned model into %DST% ...
move /y "%SRC%" "%DST%\" >nul
echo Done! Restart mini-overlay - the card will say "offline Qwen3.5-4B DSA fine-tune".
echo (To go back to the base model, delete the file from %DST%)
pause
