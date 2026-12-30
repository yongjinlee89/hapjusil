@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (echo 먼저 setup.bat을 실행해 주세요. & pause & exit /b 1)
start "" /b cmd /c "timeout /t 5 >nul & start http://localhost:8000"
.venv\Scripts\python.exe -X utf8 -m server
pause
