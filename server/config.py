import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models"
DATA = Path(os.environ.get("STEM_DATA", ROOT / "data"))
SONGS = DATA / "songs"
WEB = ROOT / "web"
os.environ.setdefault("TORCH_HOME", str(MODELS / "torch"))
os.environ.setdefault("HF_HOME", str(MODELS / "hf"))
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
for d in (MODELS, SONGS):
    d.mkdir(parents=True, exist_ok=True)

SR = 44100
SEG = SR * 6                      # 재생용 조각 길이(6초)
MAX_SECONDS = 15 * 60
STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"]

SW_URL = "https://huggingface.co/enerjazzer/BS-ROFO-SW-Fixed/resolve/main/BS-Rofo-SW-Fixed.ckpt"
SW_SHA = "24e7d35ee9c64415673d3fd33e06a67cac2c103c5df6267ba1576459c775916e"
SW_CKPT = MODELS / "sw.ckpt"
