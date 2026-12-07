@echo off
title reFORM
cd /d "%~dp0"
echo reFORM is running at http://localhost:8001
echo Keep this window open while you use it. Close it to stop.
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:8001"
python -m http.server 8001 --bind 127.0.0.1
if errorlevel 1 (
  echo.
  echo Could not start. Python 3 is needed, or port 8001 is already in use.
  pause
)
