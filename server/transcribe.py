"""스템 하나를 음표로 옮기고 박자 격자에 맞춘다."""
import numpy as np

from .config import SR

TICK = 12                                 # 한 박 = 12틱 (16분음표 3틱, 셋잇단 4틱)
RANGE = {"bass": (28, 67), "guitar": (38, 88), "vocals": (40, 84), "piano": (21, 108), "other": (28, 100)}
_sess = None


def _posteriors(x: np.ndarray):
    """Basic Pitch ONNX를 묶음 처리로 실행 → (note, onset) (프레임, 88)."""
    global _sess
    import pathlib
    import importlib.util
    import onnxruntime as ort
    import soxr
    if _sess is None:
        root = pathlib.Path(importlib.util.find_spec("basic_pitch").origin).parent
        o = ort.SessionOptions()
        o.intra_op_num_threads = 6
        _sess = ort.InferenceSession(str(root / "saved_models/icassp_2022/nmp.onnx"), o, providers=["CPUExecutionProvider"])
    y = soxr.resample(x, SR, 22050, quality="HQ").astype(np.float32)
    win, ov = 43844, 30 * 256
    hop = win - ov
    pad = np.concatenate([np.zeros(ov // 2, np.float32), y])
    n = int(np.ceil(len(pad) / hop))
    pad = np.pad(pad, (0, n * hop + win - len(pad)))
    W = np.stack([pad[i * hop:i * hop + win] for i in range(n)])[..., None]
    names = ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2"]
    N, O = [], []
    for i in range(0, n, 16):
        a, b = _sess.run(names, {_sess.get_inputs()[0].name: W[i:i + 16]})
        N.append(a[:, 15:-15].reshape(-1, 88)); O.append(b[:, 15:-15].reshape(-1, 88))
    frames = int(len(y) / hop * 142)
    return np.concatenate(N)[:frames], np.concatenate(O)[:frames]


FPS = 22050 / 256
# 창 하나는 172프레임(43844/256=171.27)이라 조각마다 조금씩 밀린다. 실제 시간으로 되돌린다.
def _time(f):
    per = 172 - 30
    return (f // per) * ((43844 - 30 * 256) / 22050) + (f % per) * 256 / 22050


def _mono(N, O, lo, hi):
    """단선율(베이스/보컬): 비터비로 한 번에 한 음만."""
    P = N[:, lo - 21:hi - 20]
    On = O[:, lo - 21:hi - 20]
    m = P.shape[1]
    E = np.concatenate([np.log(P + 1e-3), np.full((len(P), 1), np.log(0.28))], 1)
    d = np.abs(np.arange(m)[:, None] - np.arange(m)[None])
    pen = np.zeros((m + 1, m + 1))
    pen[:m, :m] = np.where(d == 0, 0, 2.2 + 0.03 * d)
    pen[m, :m] = pen[:m, m] = 1.6
    V, bk = E[0], np.zeros(E.shape, np.int16)
    for i in range(1, len(E)):
        s = V[:, None] - pen
        bk[i] = s.argmax(0)
        V = s[bk[i], np.arange(m + 1)] + E[i]
    st = np.zeros(len(E), int); st[-1] = V.argmax()
    for i in range(len(E) - 1, 0, -1):
        st[i - 1] = bk[i, st[i]]
    out, i = [], 0
    while i < len(st):
        j = i + 1
        k = st[i]
        while j < len(st) and st[j] == k:
            if k < m and j - i > 7 and On[j, k] > 0.45 and On[j, k] == On[max(0, j - 3):j + 4, k].max():
                break                     # 같은 음을 다시 친 경우
            j += 1
        if k < m and j - i >= 6:
            out.append((i, j, k + lo, float(P[i:j, k].mean())))
        i = j
    return out


def _poly(N, O, lo, hi, limit, on_th, fr_th):
    """화음 악기: 온셋 봉우리에서 시작해 음이 꺼질 때까지 추적하고 배음 유령음을 지운다."""
    P, On = N.copy(), O.copy()
    P[:, :lo - 21] = 0; P[:, hi - 20:] = 0; On[:, :lo - 21] = 0; On[:, hi - 20:] = 0
    d = np.maximum(0, np.min(np.stack([P[2:] - P[1:-1], P[2:] - P[:-2]]), 0))   # 온셋 보강
    if d.max() > 0:
        On[2:] = np.maximum(On[2:], d * On.max() / d.max())
    pk = (On[1:-1] > On[:-2]) & (On[1:-1] >= On[2:]) & (On[1:-1] > on_th)
    fs, ps = np.nonzero(pk)
    ev = []
    nxt = {}
    for f, p in sorted(zip(fs + 1, ps), reverse=True):
        end, low = f, 0
        stop = nxt.get(p, len(P))
        while end < stop and low < 8:
            low = low + 1 if P[end, p] < fr_th else 0
            end += 1
        end -= low
        if end - f >= 6:
            ev.append([f, end, p + 21, float(P[f:end, p].mean())]); nxt[p] = f
    ev.sort()
    keep = []
    for f, e, p, a in ev:
        ghost = any(abs(f - g[0]) <= 3 and p - g[2] in (12, 19, 24, 28, 31) and a < 0.62 * g[3] for g in ev if g[0] <= f + 3 and g[0] >= f - 3)
        if not ghost:
            keep.append((f, e, p, a))
    # 동시 발음 수 제한
    out = []
    for n in keep:
        same = sorted((k for k in keep if abs(k[0] - n[0]) <= 3), key=lambda k: -k[3])[:limit]
        if n in same:
            out.append(n)
    return out


def _drums(x):
    """타격마다 대역별 세기의 비율을 비교해 킥/스네어/탐/하이햇/크래시를 가른다."""
    import librosa
    m = x.mean(0)
    hop = 256
    fps = SR / hop
    S = np.abs(librosa.stft(m, n_fft=2048, hop_length=hop)) ** 2
    f = librosa.fft_frequencies(sr=SR, n_fft=2048)
    kE, tE, sE, hE = (10 * np.log10(S[(f >= a) & (f < b)].sum(0) + 1e-6) for a, b in
                      ((35, 110), (110, 350), (1500, 6000), (7500, 16000)))
    on = list(librosa.onset.onset_detect(y=m, sr=SR, hop_length=hop))
    # 큰 타격에 묻히기 쉬운 작은 하이햇은 고역만 따로 찾는다
    flux = np.maximum(0, hE - np.concatenate([hE[:3], hE[:-3]]))
    mx = np.lib.stride_tricks.sliding_window_view(np.pad(flux, 6), 13).max(1)
    for i in np.nonzero((flux == mx) & (flux > 8))[0]:
        if not on or np.abs(np.array(on) - i).min() > 6:
            on.append(int(i))
    ev = []
    for i in sorted(on):
        lv = [e[i:i + 8].max() for e in (kE, tE, sE, hE)]
        up = [a - e[max(0, i - 6):max(1, i - 2)].min() for a, e in zip(lv, (kE, tE, sE, hE))]
        ev.append((i, lv, up))
    if not ev:
        return []
    top = np.percentile(np.array([e[1] for e in ev]), 95, axis=0)
    out = []
    for i, (k, t, s, h), (uk, ut, us, uh) in ev:
        hit = []
        low = k - t                                        # 양수면 킥, 음수면 스네어나 탐
        if uk > 10 and k > top[0] - 14 and low > 0:
            hit.append(36)
            if low < 5 and s > top[2] - 3 and us > 10:
                hit.append(38)                             # 킥과 스네어 동시
        elif ut > 5 and t > top[1] - 14:
            hit.append(38 if s - t > -16 and us > 6 and s > top[2] - 12 else 45)
        if uh > 8 and h > top[3] - 14:
            j = min(i + int(0.35 * fps), len(hE) - 1)
            long = h - hE[max(i + 8, j - 6):j + 1].mean() < 9
            if h > top[3] - 1 and long and 38 not in hit:
                hit.append(49)
            elif 38 not in hit or h - s > -9:              # 스네어 자체의 고역은 하이햇으로 세지 않는다
                hit.append(42)
        out += [(i / fps, i / fps + 0.1, p, 0.8) for p in hit]
    return out


def quantize(notes, beats):
    """(시작,끝,음,세기) 초 단위 → 틱. 박마다 16분/셋잇단 격자 중 맞는 쪽을 고른다."""
    b = np.asarray(beats)
    step0, step1 = b[1] - b[0], b[-1] - b[-2]
    ext = np.concatenate([[b[0] - step0 * 8], b, [b[-1] + step1 * 8]])
    ix = np.concatenate([[-8], np.arange(len(b)), [len(b) + 7]])
    pos = lambda t: np.interp(t, ext, ix)
    if not notes:
        return []
    st = np.array([pos(n[0]) for n in notes]); en = np.array([pos(n[1]) for n in notes])
    beat = np.floor(st + 0.125).astype(int)
    trip = set()
    for k in np.unique(beat):
        fr = np.unique(np.round(st[beat == k] - k, 2))
        if len(fr) < 2:
            continue
        e4 = np.abs(fr * 4 - np.round(fr * 4)).mean() / 4
        e3 = np.abs(fr * 3 - np.round(fr * 3)).mean() / 3
        if e3 < 0.5 * e4 and np.any(np.abs(fr - np.round(fr)) > 0.2):
            trip.add(int(k))
    seen, out = {}, []
    for i, n in enumerate(notes):
        k = int(beat[i]); g = 4 if k in trip else 3
        q = k * TICK + int(round((st[i] - k) * TICK / g)) * g
        q = max(0, q)
        e = max(q + g, int(round(en[i] * TICK / 3)) * 3)
        if (q, n[2]) in seen:
            j = seen[q, n[2]]
            out[j]["e"] = max(out[j]["e"], e)
            continue
        seen[q, n[2]] = len(out)
        out.append({"q": q, "e": e, "p": int(n[2]), "v": round(float(n[3]), 2),
                    "t": round(float(n[0]), 3), "d": round(float(n[1] - n[0]), 3)})
    out.sort(key=lambda n: (n["q"], n["p"]))
    return out


def transcribe(stem: str, x: np.ndarray, beats) -> list:
    if stem == "drums":
        return quantize(_drums(x), beats)
    m = x.mean(0)
    g = np.abs(m).max()
    if g < 1e-3:
        return []
    N, O = _posteriors(m / g * 0.9)
    lo, hi = RANGE[stem]
    if stem in ("bass", "vocals"):
        ev = _mono(N, O, lo, hi)
    else:
        ev = _poly(N, O, lo, hi, {"guitar": 6, "piano": 10, "other": 6}[stem], 0.5, 0.3)
    # 스템에 새어 든 작은 소리 제거
    env = np.array([np.sqrt(np.mean(m[int(_time(f) * SR):int(_time(f) * SR) + 4410] ** 2) + 1e-12) for f, *_ in ev])
    if len(env):
        ok = env > 0.05 * np.percentile(env, 90)
        ev = [e for e, k in zip(ev, ok) if k]
    return quantize([(_time(f), _time(e), p, a) for f, e, p, a in ev], beats)


def midi(notes: list, stem: str, beats) -> bytes:
    import io
    import pretty_midi
    pm = pretty_midi.PrettyMIDI(initial_tempo=60 / float(np.median(np.diff(beats))))
    prog = {"bass": 33, "guitar": 25, "vocals": 52, "piano": 0, "other": 48, "drums": 0}[stem]
    ins = pretty_midi.Instrument(prog, is_drum=stem == "drums", name=stem)
    for n in notes:
        ins.notes.append(pretty_midi.Note(int(np.clip(50 + n["v"] * 70, 1, 127)), n["p"], n["t"], n["t"] + max(0.05, n["d"])))
    pm.instruments.append(ins)
    f = io.BytesIO(); pm.write(f)
    return f.getvalue()
