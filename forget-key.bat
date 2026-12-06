@echo off
set "KEYFILE=%APPDATA%\mini-overlay\gemini-key.txt"
if exist "%KEYFILE%" (
  del "%KEYFILE%"
  echo Saved Gemini key deleted. Next run will ask for it again.
) else (
  echo No saved key found.
)
pause
