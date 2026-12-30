@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 유튜브에서 받기가 안 될 때 실행하세요.
.venv\Scripts\python.exe -m pip install --no-cache-dir -U "yt-dlp[default]"
pause
