@echo off
rem ============================================================
rem  Asset Tracker - desktop (Electron) launcher
rem  Cleans Electron-hostile env vars, then starts desktop/launch.mjs --detach
rem  (detach: the window closes itself once the app is confirmed running)
rem ============================================================
setlocal
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "ROOT=%~dp0"
cd /d "%ROOT%"

where node >nul 2>nul
if not errorlevel 1 goto useNode

set "BUNDLED=%USERPROFILE%\.workbuddy\binaries\node\versions\22.22.2-3\node.exe"
if exist "%BUNDLED%" goto useBundled

if exist "%ROOT%node_modules\electron\dist\electron.exe" goto useElectron

echo [X] Node.js not found. Please run "npm install" in:
echo     %ROOT%
pause
exit /b 1

:useNode
node "%ROOT%desktop\launch.mjs" --detach
exit /b %errorlevel%

:useBundled
"%BUNDLED%" "%ROOT%desktop\launch.mjs" --detach
exit /b %errorlevel%

:useElectron
"%ROOT%node_modules\electron\dist\electron.exe" "%ROOT%desktop" --disable-gpu --no-sandbox
exit /b %errorlevel%
