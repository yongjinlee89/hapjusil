# 합주실

유튜브 링크나 음악 파일을 보컬·드럼·베이스·기타·피아노·그 외로 나누고, 섞고, 악보로 보며 연습하는 웹앱입니다. 분리는 이 PC의 GPU에서 돌고 휴대폰은 같은 와이파이로 접속합니다.

## 실행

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
- BS-RoFormer SW 모델은 라이선스 표기가 분명하지 않습니다. 서비스로 공개하려면 확인이 필요합니다.
- 악보 표시에는 [alphaTab](https://github.com/CoderLine/alphaTab)(MPL-2.0)과 Bravura 글꼴(OFL)을 씁니다.
- 채보는 자동 추정이라 틀린 음이 있을 수 있습니다.

## 인터넷에서 열기 (저장소 주인용)

`start-web.bat`은 이 PC를 Cloudflare 임시 터널로 인터넷에 연결하고, https://yongjinlee89.github.io/hapjusil/ 이 그 주소로 안내하게 합니다. 접속 코드를 아는 사람만 들어올 수 있고, PC와 창이 켜져 있는 동안만 열립니다. `tools/cloudflared.exe`와 GitHub CLI 로그인이 필요합니다.
