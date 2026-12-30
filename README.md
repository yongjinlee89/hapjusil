# 합주실

유튜브 링크나 음악 파일을 보컬·드럼·베이스·기타·피아노·그 외로 나누고, 섞고, 악보로 보며 연습하는 웹앱입니다. 

**바로 쓰기: https://yongjinlee89.github.io/hapjusil/**

## 웹 버전

설치도 서버도 없이, 접속한 브라우저가 분리·박자·코드·채보를 모두 처리합니다. 넣은 소리는 기기 밖으로 나가지 않고 브라우저 저장소에 남습니다.

- 음악 파일: 10분까지 6개 악기로 분리합니다. 처음 한 번 모델과 실행 파일 약 100MB를 받습니다.
- 유튜브 링크: 공식 플레이어로 구간 반복과 속도 조절을 합니다. PC의 크롬·엣지에서는 탭 소리를 공유하면 영상을 재생하는 동안 함께 분리합니다.
- 고음질: 곡 화면의 '고음질로 다시 분리'가 BS-RoFormer SW로 다시 나눕니다. 처음 한 번 352MB를 받고, GTX 1660 SUPER에서 3분 29초 곡에 약 3분 걸립니다. WebGPU와 shader-f16을 지원하는 PC에서만 버튼이 보입니다.
- 타브: 음을 누르고 윗줄로/아랫줄로를 누르면 같은 음을 다른 줄로 옮깁니다. 곡마다 저장됩니다.
- WebGPU가 되는 브라우저에서 빠릅니다. 안 되면 CPU로 돌며 곡 길이의 몇 배가 걸립니다.

배포는 `python scripts/deploy.py`가 `web/`을 `gh-pages` 브랜치로 올립니다. 브라우저용 모델은 `scripts/export_demucs.py`, `scripts/export_beat.py`, `scripts/export_roformer.py`로 만듭니다.

## PC 버전 설치

유튜브 링크를 바로 받아 고음질 모델로 분리합니다. 분리는 이 PC의 GPU에서 돌고 휴대폰은 같은 와이파이로 접속합니다.

Windows PC에 [Python 3.11](https://www.python.org/downloads/)과 [Node.js 22 이상](https://nodejs.org/)이 필요합니다. NVIDIA GPU가 없으면 CPU로 돌지만 훨씬 느립니다.

1. 이 저장소를 내려받습니다(**Code → Download ZIP** 또는 `git clone`).
2. `setup.bat`을 실행합니다. 처음 한 번 약 5GB를 내려받습니다.
3. `start.bat`을 실행하면 http://localhost:8000 이 열립니다.
4. 휴대폰은 PC 화면의 **휴대폰 연결** QR 코드로 접속. 첫 접속의 인증서 경고는 이 PC가 직접 만든 인증서라서 나옵니다. Windows 방화벽이 물으면 개인 네트워크를 허용하세요.

유튜브에서 받기가 갑자기 안 되면 `update.bat`을 실행하세요.

## 학습된 모델

저장소에는 모델이 들어 있지 않습니다. `setup.bat`이 각 배포처에서 `models/`로 받고, 고음질 모델은 SHA-256을 확인합니다.

| 모델 | 용도 | 크기 |
|---|---|---|
| [BS-RoFormer SW](https://huggingface.co/enerjazzer/BS-ROFO-SW-Fixed) | 고음질 악기 분리 | 699MB |
| [Demucs htdemucs_6s](https://github.com/adefossez/demucs) | 빠른 악기 분리 | 55MB |
| [Beat This](https://github.com/CPJKU/beat_this) | 박자 | 81MB |
| [Basic Pitch](https://github.com/spotify/basic-pitch) | 채보 | 패키지에 포함 |

## 구조

| 위치 | 역할 |
|---|---|
| `server/separate.py` | 악기 분리. 빠른 분리(Demucs) 후 고음질(BS-RoFormer SW)로 교체 |
| `server/analyze.py` | 박자(Beat This), 조성, 코드 |
| `server/transcribe.py` | 채보(Basic Pitch, 드럼은 자체 규칙), 박자 맞춤, MIDI |
| `server/songs.py` | 처리 순서와 저장 |
| `web/worklet.js` | 실시간 믹싱, 속도·음정, 구간 반복 |
| `web/engine.js` | 6초 조각 스트리밍 |
| `web/tab.js` | 타브 운지 계산, 악보 생성 |
| `tests/` | `python tests/test_transcribe.py`, `node tests/test_engine.mjs`, `node tests/test_tuner.mjs` |

단축키: 스페이스 재생, A/B 구간, L 반복, ←→ 마디, ↑↓ 속도

## 알아둘 점

- 저작권이 있는 곡은 개인 연습용으로만 쓰세요. 유튜브 약관은 영상 내려받기를 제한합니다.
- BS-RoFormer SW 모델은 라이선스 표기가 분명하지 않습니다. 웹 버전은 이 모델을 변환해 함께 배포하므로, 권리자가 요청하면 `web/models/roformer.onnx.*`를 빼면 됩니다. 나머지 기능은 그대로 돌아갑니다.
- 악보 표시에는 [alphaTab](https://github.com/CoderLine/alphaTab)(MPL-2.0)과 Bravura 글꼴(OFL)을 씁니다.
- 채보는 자동 추정이라 틀린 음이 있을 수 있습니다.
