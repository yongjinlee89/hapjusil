@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 처음 한 번만 필요합니다. 약 5GB를 내려받습니다.
if not exist .venv\Scripts\python.exe py -3.11 -m venv .venv
if not exist .venv\Scripts\python.exe (echo Python 3.11을 먼저 설치해 주세요. & pause & exit /b 1)
set PY=.venv\Scripts\python.exe
%PY% -m pip install --no-cache-dir -U pip || goto fail
%PY% -m pip install --no-cache-dir torch==2.14.1 torchaudio==2.11.0 --index-url https://download.pytorch.org/whl/cu126 || goto fail
%PY% -m pip install --no-cache-dir -r requirements.txt || goto fail
%PY% -m pip install --no-cache-dir --no-deps basic-pitch==0.4.0 || goto fail
%PY% -X utf8 scripts\fetch.py || goto fail
echo 설치가 끝났습니다. start.bat을 실행하세요.
pause
exit /b 0
:fail
echo 설치하지 못했습니다. 위 메시지를 확인해 주세요.
pause
exit /b 1
