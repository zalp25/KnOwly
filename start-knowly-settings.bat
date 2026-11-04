@echo off
rem KnOwly Settings launcher (separate app; does not start KnOwly).
rem Keep this window open while Settings runs; closing it closes Settings.
cd /d "%~dp0"
title KnOwly Settings

where node >nul 2>nul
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

node scripts\start.js --settings
if errorlevel 1 pause
