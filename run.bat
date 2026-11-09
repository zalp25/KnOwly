@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .venv (
  echo Перший запуск: встановлюю залежності...
  python -m venv .venv
  .venv\Scripts\python.exe -m pip install -r requirements.txt
  where nvidia-smi >nul 2>&1 && .venv\Scripts\python.exe -m pip install -r requirements-gpu.txt
)
.venv\Scripts\python.exe main.py
