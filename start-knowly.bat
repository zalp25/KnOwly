@echo off
rem KnOwly launcher: double-click to start (used by the desktop shortcut).
rem Keep this window open while KnOwly runs; closing it closes the app.
cd /d "%~dp0"
title KnOwly

where node >/dev/null 2>nul
if errorlevel 1 (
  echo Node.js not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)

if not exist "node_modules\electron" (
  echo First run: installing dependencies...
  call npm install
  if errorlevel 1 ( pause & exit /b 1 )
)

node scripts\start.js
if errorlevel 1 pause
