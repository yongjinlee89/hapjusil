"""곡 저장소와 처리 흐름: 받기 → 빠른 분리(바로 연주 가능) → 박자·코드 → 고음질 분리로 교체."""
import hashlib
import json
import re
import shutil
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, urlparse

import numpy as np
import soundfile as sf

from . import analyze, audio, separate, transcribe
from .config import MAX_SECONDS, SEG, SONGS, SR, STEMS

songs: dict[str, dict] = {}
gpu = threading.Lock()
save_lock = threading.Lock()
score_locks: dict[str, threading.Lock] = {}
ID = re.compile(r"^[A-Za-z0-9_-]{6,40}$")


class UserError(Exception):
    pass


def folder(sid):
    if not ID.match(sid):
        raise KeyError(sid)
    return SONGS / sid


def save(s):
    with save_lock:
        p = folder(s["id"])
        if s["id"] not in songs or not p.exists():
            return
        tmp = p / "meta.tmp"
        tmp.write_text(json.dumps(s, ensure_ascii=False), "utf8")
        tmp.replace(p / "meta.json")


def warm():
    """첫 곡이 느리지 않게 분석 모듈을 미리 불러 컴파일해 둔다."""
    x = np.random.default_rng(0).standard_normal((2, SR * 4)).astype(np.float32) * 0.1
    z = np.zeros_like(x)
    analyze.harmony({"guitar": x, "piano": z, "other": z, "bass": x}, [i * 0.5 for i in range(8)], [0, 4])


def load_all():
    threading.Thread(target=warm, daemon=True).start()
    for f in SONGS.glob("*/meta.json"):
        try:
            s = json.loads(f.read_text("utf8"))
            songs[s["id"]] = s
        except (ValueError, KeyError):
            continue
        if s["status"] == "working":
            start(s)
        elif s.get("upgrading"):
            threading.Thread(target=guard, args=(upgrade, s), daemon=True).start()


def video_id(url: str) -> str:
    u = urlparse(url.strip() if "//" in url else "https://" + url.strip())
    host = (u.hostname or "").lower()
    vid = None
    if host == "youtu.be":
        vid = u.path[1:].split("/")[0]
    elif host == "youtube.com" or host.endswith(".youtube.com"):
        vid = parse_qs(u.query).get("v", [None])[0]
        m = re.match(r"^/(shorts|live|embed)/([^/]+)", u.path)
        if not vid and m:
            vid = m[2]
    if not vid or not re.match(r"^[A-Za-z0-9_-]{11}$", vid):
        raise UserError("유튜브 영상 주소가 아닙니다. youtube.com 또는 youtu.be 링크를 넣어 주세요.")
    return vid


def create(sid, title, quality, source):
    old = songs.get(sid)
    if old and old["status"] != "error":
        if quality == "hq" and old["quality"] == "fast" and old["status"] == "ready" and (folder(sid) / "mix.flac").exists():
            old.update(quality="hq", upgrading=True)
            save(old)
            threading.Thread(target=guard, args=(upgrade, old), daemon=True).start()
        return old
    if sum(x["status"] == "working" for x in songs.values()) >= 5:
        raise UserError("처리 중인 곡이 많습니다. 끝난 뒤 다시 넣어 주세요.")
    folder(sid).mkdir(parents=True, exist_ok=True)
    s = {"id": sid, "title": title, "artist": "", "source": source, "quality": quality, "status": "working",
         "stage": "대기 중", "progress": 0, "created": time.time(), "rev": None, "upgrading": False, "error": None}
    songs[sid] = s
    save(s)
    start(s)
    return s


def from_url(url, quality):
    vid = video_id(url)
    return create(vid, "불러오는 중", quality, "https://www.youtube.com/watch?v=" + vid)


def from_file(tmp, name, quality):
    h = hashlib.sha1()
    with open(tmp, "rb") as f:
        while b := f.read(1 << 20):
            h.update(b)
    sid = "file-" + h.hexdigest()[:16]
    folder(sid).mkdir(parents=True, exist_ok=True)
    shutil.move(str(tmp), folder(sid) / "source.bin")
    return create(sid, name, quality, "file")


def start(s):
    threading.Thread(target=guard, args=(process, s), daemon=True).start()


def guard(fn, s):
    try:
        fn(s)
    except Exception as e:
        if s["id"] not in songs:
            return                                        # 처리 중에 삭제된 곡
        traceback.print_exc()
        msg = str(e) if isinstance(e, (UserError, ValueError)) else f"처리 중 오류가 났습니다. ({type(e).__name__})"
        if s.get("rev"):
            s.update(upgrading=False, upgrade_error="고음질 분리에 실패해 빠른 분리 결과를 유지합니다. " + msg)
        else:
            s.update(status="error", error=msg)
        save(s)


def step(s, stage, p):
    if s["id"] not in songs:
        raise RuntimeError("deleted")
    s["stage"], s["progress"] = stage, round(p, 3)


def download(s):
    import yt_dlp

    def hook(d):
        tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
        if tot:
            step(s, "유튜브에서 받는 중", 0.02 + 0.13 * d.get("downloaded_bytes", 0) / tot)
    out = folder(s["id"])
    opts = {"format": "bestaudio/best", "outtmpl": str(out / "source.%(ext)s"), "noplaylist": True, "quiet": True,
            "no_warnings": True, "noprogress": True, "progress_hooks": [hook], "js_runtimes": {"node": {}, "deno": {}},
            "concurrent_fragment_downloads": 4, "ffmpeg_location": audio.FFMPEG}
    try:
        with yt_dlp.YoutubeDL(opts) as y:
            info = y.extract_info(s["source"], download=False)
            if info.get("is_live"):
                raise UserError("실시간 방송은 분리할 수 없습니다.")
            if (info.get("duration") or 0) > MAX_SECONDS:
                raise UserError("15분이 넘는 영상은 지원하지 않습니다.")
            s.update(title=info.get("title") or s["id"], artist=info.get("artist") or info.get("uploader") or "")
            info = y.process_ie_result(info, download=True)
    except yt_dlp.utils.DownloadError as e:
        t = str(e)
        if "Private" in t or "unavailable" in t:
            raise UserError("비공개이거나 볼 수 없는 영상입니다.")
        if "age" in t.lower() and "confirm" in t.lower():
            raise UserError("로그인이 필요한 영상(연령 제한)이라 받을 수 없습니다.")
        print(t)
        raise UserError("유튜브에서 받지 못했습니다. 잠시 뒤 다시 시도하거나 update.bat을 실행해 주세요.")


def process(s):
    d = folder(s["id"])
    step(s, "유튜브에서 받는 중" if s["source"] != "file" else "파일 읽는 중", 0.02)
    t0 = time.time()
    src = next(d.glob("source.*"), None)
    if src is None or src.suffix == ".part":
        download(s)
        src = next(p for p in d.glob("source.*") if p.suffix != ".part")
    step(s, "오디오 변환 중", 0.16)
    mix = audio.decode(src, MAX_SECONDS)
    sf.write(d / "mix.flac", mix.T, SR, subtype="PCM_24")
    src.unlink()
    s["duration"], s["n"] = mix.shape[1] / SR, mix.shape[1]
    t1 = time.time()
    step(s, "악기 분리 대기 중", 0.18)
    with gpu:
        stems = separate.fast(mix, lambda p: step(s, "악기 분리 중", 0.18 + 0.5 * p))
        t2 = time.time()
        step(s, "박자 찾는 중", 0.70)
        bt, downs, meter = analyze.beats(mix, separate.DEVICE)
    step(s, "코드 분석 중", 0.82)
    with ThreadPoolExecutor(1) as ex:                      # 저장과 코드 분석을 동시에
        job = ex.submit(analyze.harmony, stems, bt, downs)
        publish(s, stems, "fast")
        chords, key = job.result()
    s.update(beats=bt, downs=downs, meter=meter, chords=chords, key=key, seg=SEG, sr=SR,
             bpm=round(60 / float(np.median(np.diff(bt))), 1), status="ready", stage="", progress=1,
             upgrading=s["quality"] == "hq",
             timing={"받기": round(t1 - t0, 1), "빠른 분리": round(t2 - t1, 1), "분석·저장": round(time.time() - t2, 1)})
    save(s)
    if s["upgrading"]:
        upgrade(s, mix)


def upgrade(s, mix=None):
    d = folder(s["id"])
    if mix is None:
        mix = sf.read(d / "mix.flac", dtype="float32")[0].T.copy()
    s["stage"], s["progress"] = "고음질 분리 대기 중", 0
    with gpu:
        t = time.time()
        stems = separate.best(mix, lambda p: step(s, "고음질로 다시 분리 중", p))
    s.setdefault("timing", {})["고음질 분리"] = round(time.time() - t, 1)
    chords, key = analyze.harmony(stems, s["beats"], s["downs"])   # 깨끗해진 소리로 코드도 다시
    publish(s, stems, "hq")
    s.update(chords=chords, key=key, upgrading=False, stage="", progress=1, upgrade_error=None)
    save(s)
    (d / "mix.flac").unlink(missing_ok=True)


def publish(s, stems, rev):
    if s["id"] not in songs:
        raise RuntimeError("deleted")
    d = folder(s["id"])
    present = audio.write_segments(d / rev, stems)
    old = s.get("rev")
    s.update(present=present, peaks={k: audio.peaks(stems[k]) for k in STEMS}, rev=rev)
    save(s)
    if old and old != rev:                                 # 재생 중인 기기가 갈아탈 시간을 준다
        threading.Timer(120, lambda: shutil.rmtree(d / old, ignore_errors=True)).start()


def delete(sid):
    songs.pop(sid)
    shutil.rmtree(folder(sid), ignore_errors=True)


def stem(s, name):
    return audio.read_stem(folder(s["id"]) / s["rev"], name, s["present"][name], s["n"])


def score(s, name):
    rev = s["rev"]
    p = folder(s["id"]) / f"score-{rev}-{name}.json"
    with save_lock:
        lk = score_locks.setdefault(f"{s['id']}/{name}", threading.Lock())
    with lk:
        if p.exists():
            return json.loads(p.read_text("utf8"))
        r = {"rev": rev, "notes": transcribe.transcribe(name, stem(s, name), s["beats"])}
        p.write_text(json.dumps(r), "utf8")
        return r


def render(s, gains: dict, a=0.0, b=None):
    out = np.zeros((2, s["n"]), np.float32)
    for k in STEMS:
        l, r = gains.get(k, (0, 0))
        if l or r:
            x = stem(s, k)
            out[0] += x[0] * l; out[1] += x[1] * r
    out = out[:, int(a * SR):int(b * SR) if b else None]
    return out / max(1.0, float(np.abs(out).max()) / 0.98) if out.size else out
