"""모델을 내려받는다. python scripts/fetch.py"""
import hashlib
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from server import config as c


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while b := f.read(1 << 20):
            h.update(b)
    return h.hexdigest()


if not c.SW_CKPT.exists() or sha(c.SW_CKPT) != c.SW_SHA:
    print("고음질 분리 모델 받는 중 (699MB)", flush=True)
    tmp = c.SW_CKPT.with_suffix(".tmp")
    urllib.request.urlretrieve(c.SW_URL, tmp)
    if sha(tmp) != c.SW_SHA:
        tmp.unlink()
        sys.exit("모델 파일의 해시가 맞지 않아 중단했습니다.")
    tmp.replace(c.SW_CKPT)
print("빠른 분리 모델과 박자 모델 확인 중", flush=True)
from demucs.pretrained import get_model
get_model("htdemucs_6s")
from beat_this.inference import Audio2Beats
Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
print("모델 준비 완료")
