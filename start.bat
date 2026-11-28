@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Asset Tracker

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [ERROR] Node.js not found in PATH.
  echo   Please install Node.js 22 or newer, then run this file again.
  echo.
  pause
  exit /b 1
)

echo.
echo   Starting Asset Tracker ...
echo.

node --experimental-sqlite --no-warnings server.js

echo.
echo   Server stopped. Press any key to close this window.
pause >nul
