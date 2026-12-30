"""박자, 조성, 코드 분석."""
import numpy as np

from .config import SR

NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
QUAL = {  # 이름: (구성음, 사전 가중치)
    "": ([0, 4, 7], 0.0), "m": ([0, 3, 7], 0.0), "7": ([0, 4, 7, 10], -0.05),
    "m7": ([0, 3, 7, 10], -0.04), "maj7": ([0, 4, 7, 11], -0.05),
    "sus4": ([0, 5, 7], -0.07), "dim": ([0, 3, 6], -0.08),
    "5": ([0, 7], 0.0),                  # 화음 악기가 쉬는 곳에서만 사용(베이스 근음)
}
_beat = None


def beats(mix: np.ndarray, device: str):
    global _beat
    if _beat is None:
        from beat_this.inference import Audio2Beats
        _beat = Audio2Beats(checkpoint_path="final0", device=device, dbn=False)
    b, d = _beat(mix.mean(0), SR)
    b, d = np.asarray(b, float), np.asarray(d, float)
    if len(b) < 8:                       # 박자가 없는 곡: 120BPM 격자로 대체
        b = np.arange(0, mix.shape[1] / SR, 0.5)
        d = b[::4]
    return fill(b, d)


def fill(b, d):
    """놓친 박을 채우고 마디 첫 박 표시를 정리한다."""
    med = np.median(np.diff(b))
    out = [b[0]]
    for x in b[1:]:
        gap = x - out[-1]
        local = np.median(np.diff(out[-9:])) if len(out) > 4 else med
        k = int(round(gap / local))
        if k > 1:
            out.extend(out[-1] + gap * np.arange(1, k) / k)
        out.append(x)
    b = np.array(out)
    idx = np.unique([int(np.abs(b - x).argmin()) for x in d]) if len(d) else np.arange(0, len(b), 4)
    n = np.diff(idx)
    meter = int(np.bincount(n).argmax()) if len(n) else 4
    if meter not in (2, 3, 4, 5, 6, 7):
        meter = 4
    downs = [int(idx[0])]
    for x in idx[1:]:
        while x - downs[-1] >= 2 * meter:
            downs.append(downs[-1] + meter)
        if x - downs[-1] >= 2:
            downs.append(int(x))
    while len(b) - downs[-1] > meter:
        downs.append(downs[-1] + meter)
    while downs[0] >= meter:
        downs.insert(0, downs[0] - meter)
    if downs[0] > 0:
        downs.insert(0, 0)
    return [round(float(x), 4) for x in b], downs, meter


def harmony(stems: dict, bt: list, downs: list):
    """박 단위 크로마 + 비터비로 코드 추정. 드럼과 보컬은 뺀다."""
    import librosa
    import soxr
    harm = soxr.resample((stems["guitar"] + stems["piano"] + stems["other"]).mean(0), SR, 22050, quality="HQ")
    bass = soxr.resample(stems["bass"].mean(0), SR, 22050, quality="HQ")
    hop = 1024
    ch = librosa.feature.chroma_cqt(y=harm + 0.5 * bass, sr=22050, hop_length=hop, bins_per_octave=24, norm=None)
    cb = librosa.feature.chroma_cqt(y=bass, sr=22050, hop_length=hop, fmin=librosa.note_to_hz("E1"),
                                    n_octaves=3, norm=None)
    edges = np.append(bt, bt[-1] + (bt[-1] - bt[-2]))
    fr = np.clip((edges * 22050 / hop).astype(int), 0, ch.shape[1] - 1)
    C = np.stack([np.median(ch[:, a:max(b, a + 1)], 1) for a, b in zip(fr[:-1], fr[1:])])
    B = np.stack([cb[:, a:max(b, a + 1)].mean(1) for a, b in zip(fr[:-1], fr[1:])])
    level = C.sum(1)
    amp = np.array([np.sqrt(np.mean(harm[int(a * 22050):max(int(b * 22050), int(a * 22050) + 1)] ** 2) + 1e-12)
                    if a * 22050 < len(harm) else 0 for a, b in zip(edges[:-1], edges[1:])])
    thin = amp < 0.2 * np.percentile(amp, 90)
    C = C / (np.linalg.norm(C, axis=1, keepdims=True) + 1e-9)
    B = B / (np.linalg.norm(B, axis=1, keepdims=True) + 1e-9)

    T, pri, lab, roots = [], [], [], []
    for q, (iv, p) in QUAL.items():
        for r in range(12):
            t = np.zeros(12)
            for k, i in enumerate(iv):
                t[(r + i) % 12] = 1.0 if k < 3 else 0.7
            T.append(t / np.linalg.norm(t)); pri.append(p); lab.append((r, q)); roots.append(r)
    S = C @ np.array(T).T + 0.18 * B[:, roots] + np.array(pri)
    five = np.array([q == "5" for _, q in lab])
    S[np.ix_(~thin, five)] -= 1.0        # 화음이 들리면 3음까지 판단
    S[np.ix_(thin, ~five)] -= 0.5
    S[np.ix_(thin, five)] = B[thin][:, np.array(roots)[five]] * 1.2
    quiet = level < 0.04 * np.percentile(level, 90)
    S = np.concatenate([S, np.where(quiet, 2.0, 0.35)[:, None]], 1)

    dn = set(downs)
    n, m = S.shape
    V, bk = S[0].copy(), np.zeros((n, m), int)
    for i in range(1, n):                # 마디 첫 박에서는 코드가 바뀌기 쉽게
        pen = 0.12 if i in dn else 0.30
        j = V.argmax()
        stay = V >= V[j] - pen
        bk[i] = np.where(stay, np.arange(m), j)
        V = np.where(stay, V, V[j] - pen) + S[i]
    path = [int(V.argmax())]
    for i in range(n - 1, 0, -1):
        path.append(int(bk[i, path[-1]]))
    path.reverse()

    maj = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    mnr = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    tot = C[~quiet].sum(0) if (~quiet).any() else C.sum(0)
    ks = [(np.corrcoef(tot, np.roll(p, r))[0, 1], r, mode) for p, mode in ((maj, "major"), (mnr, "minor")) for r in range(12)]
    _, kr, mode = max(ks)

    chords, prev = [], None
    for i, p in enumerate(path):
        c = None if p == m - 1 else lab[p]
        if i == 0 or c != prev:
            chords.append({"b": i, "root": c[0] if c else None, "q": c[1] if c else ""})
        prev = c
    return chords, {"root": int(kr), "mode": mode}
