"""web/ 폴더를 GitHub Pages(gh-pages 브랜치)로 올린다. 모델 때문에 용량이 커서 기록 없이 한 커밋만 유지한다."""
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def git(*a, cwd=ROOT):
    return subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, text=True, encoding="utf8").stdout.strip()


need = ["models/demucs6.onnx", "models/beat.onnx", "models/pitch.onnx", "models/roformer.onnx.0", "vendor/ort/ort.webgpu.min.mjs"]
miss = [n for n in need if not (ROOT / "web" / n).exists()]
if miss:
    raise SystemExit(f"없는 파일: {miss} (gh-pages 브랜치에서 가져오거나 scripts/export_*.py로 만드세요)")
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as t:
    d = Path(t) / "site"
    shutil.copytree(ROOT / "web", d, ignore=shutil.ignore_patterns("test-*"))
    (d / ".nojekyll").touch()
    git("init", "-q", "-b", "gh-pages", cwd=d)
    for k in ("user.name", "user.email"):
        git("config", k, git("config", k), cwd=d)
    git("config", "core.autocrlf", "false", cwd=d)
    git("add", "-A", cwd=d)
    git("commit", "-q", "-m", "웹 배포 " + git("rev-parse", "--short", "HEAD"), cwd=d)
    git("remote", "add", "origin", git("remote", "get-url", "origin"), cwd=d)
    try:                                       # 이미 올라간 모델을 다시 보내지 않도록 원격에 있는 파일 목록만 받아 둔다
        git("fetch", "-q", "--depth=1", "--filter=blob:none", "origin", "gh-pages", cwd=d)
    except subprocess.CalledProcessError:
        pass
    git("push", "-q", "-f", "origin", "gh-pages", cwd=d)
print("올렸습니다. 1~2분 뒤 반영됩니다.")
