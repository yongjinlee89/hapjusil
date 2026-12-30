"""악기 분리. fast = Demucs 6스템, best = BS-RoFormer SW 6스템."""
import gc
import math
import threading

import numpy as np
import torch
import torch.nn.functional as F

from .config import SR, STEMS, SW_CKPT

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
torch.backends.cudnn.benchmark = True
SW_ORDER = ["bass", "drums", "other", "vocals", "guitar", "piano"]
CHUNK = 588800                       # 모델이 학습된 길이(13.35초)
_cache = {}
_timer = None


def device_name():
    return torch.cuda.get_device_name(0) if DEVICE == "cuda" else "CPU (느림)"


def _model(name):
    """모델은 하나만 VRAM에 올리고, 5분 동안 안 쓰면 내린다."""
    global _timer
    if _timer:
        _timer.cancel()
    if name not in _cache:
        release()
        _cache[name] = {"fast": _load_fast, "best": _load_best}[name]()
    return _cache[name]


def release():
    _cache.clear()
    _rot.clear()
    gc.collect()
    if DEVICE == "cuda":
        torch.cuda.empty_cache()


def _later():
    global _timer
    from . import songs

    def go():
        with songs.gpu:
            release()
    _timer = threading.Timer(300, go)
    _timer.daemon = True
    _timer.start()


def _load_fast():
    from demucs.pretrained import get_model
    return get_model("htdemucs_6s").to(DEVICE).eval()


_rot = {}


def _rope(x, emb):
    """회전 위치 인코딩을 복소수 곱 한 번으로(원래 구현은 cat과 곱셈을 여러 번 한다)."""
    n = x.shape[-2]
    key = (n, x.device, id(emb))
    if key not in _rot:
        f = torch.arange(n, device=x.device, dtype=torch.float32)[:, None] * emb.freqs.detach().float()[None]
        _rot[key] = torch.polar(torch.ones_like(f), f)
    return torch.view_as_real(torch.view_as_complex(x.float().unflatten(-1, (-1, 2))) * _rot[key]).flatten(-2).to(x.dtype)


def _attention(self, x, value_residual=None):
    x = self.norm(x)
    q, k, v = self.to_qkv(x).unflatten(-1, (3, self.heads, -1)).permute(2, 0, 3, 1, 4)
    q, k = _rope(q, self.rotary_embed), _rope(k, self.rotary_embed)
    o = F.scaled_dot_product_attention(q, k, v)
    del q, k, v
    o.mul_(self.to_gates(x).sigmoid_().transpose(1, 2)[..., None])
    return self.to_out(o.transpose(1, 2).flatten(2)), None


def _transformer(self, x, value_residual=None):
    for attn, ff in self.layers:
        x = x + attn(x)[0]
        for part in x.chunk(4):              # 나눠 계산해 VRAM 최고점을 낮춘다
            part.add_(ff(part))
    return self.norm(x), None


def _half_is_faster():
    """GTX 16 시리즈처럼 fp16 행렬곱이 오히려 느린 GPU가 있어 직접 재 본다."""
    import time
    if DEVICE != "cuda":
        return False
    t = {}
    for dt in (torch.float32, torch.float16):
        a = torch.randn(2048, 2048, device="cuda", dtype=dt)
        a @ a
        torch.cuda.synchronize()
        t0 = time.perf_counter()
        for _ in range(5):
            a @ a
        torch.cuda.synchronize()
        t[dt] = time.perf_counter() - t0
    return t[torch.float16] < t[torch.float32]


def _load_best():
    from bs_roformer import bs_roformer as B
    from bs_roformer.bs_roformer import BSRoformer
    B.Attention.forward = _attention
    B.Transformer.forward = _transformer
    bands = (2,) * 24 + (4,) * 12 + (12,) * 8 + (24,) * 8 + (48,) * 8 + (128, 129)
    m = BSRoformer(dim=256, depth=12, stereo=True, num_stems=6, time_transformer_depth=1, freq_transformer_depth=1,
                   freqs_per_bands=bands, dim_head=64, heads=8, attn_dropout=0.0, ff_dropout=0.0, flash_attn=True,
                   stft_n_fft=2048, stft_hop_length=512, stft_win_length=2048, stft_normalized=False,
                   mask_estimator_depth=2)
    sd = torch.load(SW_CKPT, map_location="cpu", weights_only=True)
    m.load_state_dict(sd.get("state", sd.get("state_dict", sd)))
    return m.to(DEVICE).eval()


def _window(n):
    return torch.hann_window(n + 2, periodic=False)[1:-1]


@torch.inference_mode()
def _run(model, mix, chunk, overlap, order, progress, amp, scale):
    """겹쳐 자른 조각을 분리해 한 창으로 이어 붙인다. 무음 조각은 건너뛴다."""
    n = mix.shape[1]
    step = int(chunk * (1 - overlap))
    pad = chunk - step
    x = torch.from_numpy(np.pad(mix, ((0, 0), (pad, pad)), mode="reflect" if n > pad else "constant"))
    total = x.shape[1]
    count = max(1, math.ceil((total - chunk) / step) + 1)
    x = F.pad(x, (0, (count - 1) * step + chunk - total))
    out = torch.zeros(len(order), 2, x.shape[1])
    wsum = torch.zeros(x.shape[1])
    win = _window(chunk)
    gwin = win.to(DEVICE)
    for i in range(count):
        a = i * step
        part = x[:, a:a + chunk]
        if part.abs().max() > 1e-4:
            y = model((part * scale)[None].to(DEVICE)) if not amp else _amp(model, (part * scale)[None].to(DEVICE))
            y = y[0].float()
            if not torch.isfinite(y).all():
                raise FloatingPointError
            out[..., a:a + y.shape[-1]] += (y / scale * gwin[:y.shape[-1]]).cpu()
        wsum[a:a + chunk] += win
        progress((i + 1) / count)
    out = (out / wsum.clamp_min(1e-6))[..., pad:pad + n].numpy()
    return {s: out[k] for k, s in enumerate(order)}


def _amp(model, x):
    with torch.autocast("cuda", dtype=torch.float16):
        return model(x)


def _finish(stems, mix):
    """분리에서 빠진 소리를 '그 외'에 더해, 전부 합치면 원곡과 똑같게 한다."""
    stems["other"] = mix - sum(stems[s] for s in STEMS if s != "other")
    return stems


def fast(mix, progress=lambda p: None):
    m = _model("fast")
    net = m.models[0]
    ref = mix.mean(0)
    mean, std = float(ref.mean()), float(ref.std()) + 1e-8
    seg = int(float(net.segment) * SR)
    try:
        s = _run(net, mix - mean, seg, 0.25, list(net.sources), progress, False, 1 / std)
    finally:
        _later()
    return _finish(s, mix)


def best(mix, progress=lambda p: None, overlap=0.5, amp=None):
    m = _model("best")
    if amp is None:
        amp = _cache.setdefault("half", _half_is_faster()) if "half" not in _cache else _cache["half"]
    try:
        try:
            s = _run(m, mix, CHUNK, overlap, SW_ORDER, progress, amp, 1.0)
        except FloatingPointError:        # 일부 GPU의 반정밀도 오류: 단정밀도로 다시
            s = _run(m, mix, CHUNK, overlap, SW_ORDER, progress, False, 1.0)
    finally:
        _later()
    return _finish(s, mix)
