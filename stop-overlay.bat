@echo off
echo Closing all mini-overlay / Electron copies...
taskkill /f /im mini-overlay.exe >nul 2>&1
taskkill /f /im electron.exe >nul 2>&1
echo Done. Still running - should say "No tasks":
tasklist /fi "imagename eq mini-overlay.exe"
tasklist /fi "imagename eq electron.exe"
tasklist /fi "imagename eq mini-overlay.exe" > "%~dp0stop-log.txt"
tasklist /fi "imagename eq electron.exe" >> "%~dp0stop-log.txt"
pause
