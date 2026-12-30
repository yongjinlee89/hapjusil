@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" /b cmd /c "timeout /t 8 >nul & start http://localhost:8000"
.venv\Scripts\python.exe -X utf8 scripts\web.py
pause
