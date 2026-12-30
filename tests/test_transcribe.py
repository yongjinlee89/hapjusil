"""정답을 아는 합성 연주로 채보 정확도 확인: python tests/test_transcribe.py"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import numpy as np
from server import analyze, transcribe
from server.config import SR


def pluck(midi, dur, rng):
    f = 440 * 2 ** ((midi - 69) / 12)
    t = np.arange(int(dur * SR)) / SR
    y = sum(np.sin(2 * np.pi * f * k * t * (1 + 1e-4 * k * k) + rng.uniform(0, 6)) * np.exp(-t * (1.5 + 0.8 * k)) / k ** 1.2
            for k in range(1, 14) if f * k < SR / 2.2)
    y[:200] *= np.linspace(0, 1, 200); y[-800:] *= np.linspace(1, 0, 800)
    return y


def render(seq, spb, rng):
    out = np.zeros(int((max(q + d for q, d, _ in seq) / 12 * spb + 1) * SR) + SR)
    for q, d, p in seq:
        a, y = int((0.5 + q / 12 * spb) * SR), pluck(p, d / 12 * spb * 0.95, rng)
        out[a:a + len(y)] += y
    return np.tile((out / np.abs(out).max() * 0.6).astype(np.float32), (2, 1))


def f1(ref, got):
    r, g = {(q, p) for q, _, p in ref}, {(n["q"], n["p"]) for n in got}
    k = len(r & g)
    return 2 * k / (len(r) + len(g))


rng = np.random.default_rng(1)
spb = 60 / 104
beats = [round(0.5 + i * spb, 4) for i in range(140)]
bass, solo, chords = [], [], []
for bar in range(24):
    root = [40, 36, 43, 38][bar % 4]
    for i, (q, d) in enumerate([(0, 9), (9, 3), (12, 12), (24, 6), (30, 6), (36, 12)]):
        bass.append((bar * 48 + q, d, root - 12 * (root > 40) + [0, 0, 7, 12, 10, 7][i]))
    q = 0
    while q < 48:
        d = int(rng.choice([3, 6, 6, 12])); d = min(d, 48 - q)
        solo.append((bar * 48 + q, d, int(rng.choice([57, 60, 62, 64, 67, 69, 72, 74])))); q += d
    if bar % 2:
        solo = [s for s in solo if s[0] < bar * 48] + [(bar * 48 + k * 4, 4, int(rng.choice([57, 60, 64, 67, 72]))) for k in range(12)]
    for h in (0, 24):
        for p in ([40, 47, 52, 55, 59, 64], [48, 52, 55, 60, 64], [43, 47, 50, 55, 59, 67], [50, 57, 62, 66])[bar % 4]:
            chords.append((bar * 48 + h, 24, p))
bad = 0
for name, stem, seq, need in (("베이스", "bass", bass, .85), ("기타 솔로", "guitar", solo, .8), ("기타 코드", "guitar", chords, .75)):
    x = render(seq, spb, rng)
    s = f1(seq, transcribe.transcribe(stem, x, beats))
    print(f"{name}: 음높이+박자 위치 F1 = {s:.3f}")
    bad += s < need
# 드럼
def drum(p):
    t = np.arange(int(.3 * SR)) / SR; n = rng.standard_normal(len(t))
    hp = lambda x, fc: np.fft.irfft(np.fft.rfft(x) * (np.fft.rfftfreq(len(x), 1 / SR) > fc), len(x))
    if p == 36: return np.sin(2 * np.pi * (52 * t + 60 / 40 * (1 - np.exp(-40 * t)))) * np.exp(-t * 14) + .03 * hp(n, 2000) * np.exp(-t * 300)
    if p == 38: return .6 * np.sin(2 * np.pi * 190 * t) * np.exp(-t * 22) + .25 * hp(n, 1200) * np.exp(-t * 20)
    if p == 45: return .9 * np.sin(2 * np.pi * 135 * t) * np.exp(-t * 11) + .01 * hp(n, 2000) * np.exp(-t * 80)
    return .12 * hp(n, 7000) * np.exp(-t * 45)
dr = [(b * 48 + q, 3, p) for b in range(20) for q, p in
      [(h * 6, 42) for h in range(8)] + [(0, 36), (12, 38), (18, 36), (24, 36), (36, 38)] + ([(42, 45), (45, 45)] if b % 4 == 3 else [])]
y = np.zeros(int(80 * 12 / 12 * spb * SR + 3 * SR))
for q, _, p in dr:
    a = int((.5 + q / 12 * spb) * SR); v = drum(p); y[a:a + len(v)] += v
got = transcribe.transcribe("drums", np.tile((y / np.abs(y).max() * .8).astype(np.float32), (2, 1)), beats)
for p, n in ((36, "킥"), (38, "스네어"), (45, "탐"), (42, "하이햇")):
    s = f1([r for r in dr if r[2] == p], [g for g in got if g["p"] == p]); print(f"드럼 {n}: F1 = {s:.3f}"); bad += s < .8
# 코드 인식
z = np.zeros_like(render(chords, spb, rng)); b = render(bass, spb, rng)[:, :z.shape[1]]; b = np.pad(b, ((0, 0), (0, z.shape[1] - b.shape[1])))
nb = 96
ch, key = analyze.harmony({"guitar": render(chords, spb, rng), "piano": z, "other": z, "bass": b * 0}, beats[:nb], list(range(0, nb, 4)))
at = lambda i: [c for c in ch if c["b"] <= i][-1]
want = [(4, "m"), (0, ""), (7, ""), (2, "")]
ok = np.mean([(at(i)["root"], at(i)["q"]) == want[i // 4 % 4] for i in range(nb)])
print(f"코드: {ok:.3f}", key)
sys.exit(bool(bad or ok < .85))
