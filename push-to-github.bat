@echo off
cd /d "%~dp0"
where git >nul 2>&1 || (echo Git is not installed. Get it from https://git-scm.com then run this again. & pause & exit /b 1)
if not exist ".git" git init
git add .
git commit -m "mini-overlay: Electron AI overlay + reverse engineering and security fixes"
git branch -M main
git remote remove origin >nul 2>&1
git remote add origin https://github.com/BhanuPrakash6640/cheat.git
echo A GitHub sign-in window may pop up - sign in there.
git push -u origin main
pause
