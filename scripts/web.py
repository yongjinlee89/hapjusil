"""이 PC의 앱을 인터넷에서 열 수 있게 연결한다. start-web.bat이 실행한다.

cloudflared가 만든 임시 주소를 gh-pages 브랜치의 server.json에 적어 두면
고정 주소(GitHub Pages)가 그곳으로 안내한다. 끄면 주소를 지운다.
"""
import base64
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXE = ROOT / "tools" / "cloudflared.exe"
PUBLIC = ROOT / "data" / "public.url"
REPO = "yongjinlee89/hapjusil"
PAGE = "https://yongjinlee89.github.io/hapjusil/"


def gh(*a, body=None):
    return subprocess.run(["gh", "api", *a], input=body, capture_output=True, text=True, encoding="utf-8")


def announce(url):
    path = f"repos/{REPO}/contents/server.json"
    old = gh(f"{path}?ref=gh-pages", "-q", ".sha")
    body = {"message": "서버 상태 갱신", "branch": "gh-pages",
            "content": base64.b64encode(json.dumps({"url": url}).encode()).decode()}
    if old.returncode == 0:
        body["sha"] = old.stdout.strip()
    r = gh("-X", "PUT", path, "--input", "-", body=json.dumps(body))
    if r.returncode:
        raise SystemExit("GitHub에 주소를 적지 못했습니다: " + r.stderr.strip())


def main():
    if not EXE.exists():
        raise SystemExit("tools\\cloudflared.exe가 없습니다.")
    server = subprocess.Popen([sys.executable, "-X", "utf8", "-m", "server"], cwd=ROOT)
    tunnel = None
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen("http://127.0.0.1:8001/", timeout=2)
                break
            except OSError:
                if server.poll() is not None:
                    raise SystemExit("서버가 켜지지 않았습니다. 이미 start.bat이 켜져 있으면 끄고 다시 실행하세요.")
                time.sleep(1)
        tunnel = subprocess.Popen([str(EXE), "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:8001"],
                                  stderr=subprocess.PIPE, stdout=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace")
        shown = False
        for line in tunnel.stderr:                        # 계속 읽어야 연결 프로그램이 멈추지 않는다
            m = re.search(r"https://[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com", line)
            if m and not shown:
                shown = True
                announce(m[0])
                PUBLIC.write_text(PAGE)
                print(f"\n인터넷 주소: {PAGE}\n접속 코드: 앱의 '휴대폰 연결'에서 확인하세요. 이 창을 닫으면 연결이 끊깁니다.\n", flush=True)
        raise SystemExit("인터넷 연결이 끊겼습니다. 다시 실행해 주세요.")
    except KeyboardInterrupt:
        pass
    finally:
        PUBLIC.unlink(missing_ok=True)
        for p in (tunnel, server):
            if p and p.poll() is None:
                p.terminate()
        if tunnel:
            announce("")


main()
