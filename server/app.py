import json
import os
import secrets
import socket
import tempfile
import time
from pathlib import Path
from urllib.parse import quote, urlparse

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import audio, separate, songs, transcribe
from .config import DATA, STEMS, WEB

HTTP, HTTPS, TUNNEL = 8000, 8443, 8001             # TUNNEL: 인터넷 연결용, 항상 접속 코드 필요
PUBLIC = DATA / "public.url"                           # scripts/web.py가 켜져 있는 동안만 존재
_fails: list[float] = []
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
key_file = DATA / "access.key"
if not key_file.exists():
    key_file.write_text(secrets.token_urlsafe(18))
KEY = key_file.read_text().strip()


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))                      # 실제 전송 없이 기본 경로의 주소만 확인
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


@app.middleware("http")
async def protect(req: Request, nxt):
    host = req.headers.get("host", "")
    origin = req.headers.get("origin")
    if origin and urlparse(origin).netloc != host:       # 다른 사이트가 보내는 요청 차단
        return JSONResponse({"detail": "허용되지 않은 요청입니다."}, 403)
    if req.scope["server"][1] == HTTP:                   # 이 PC 전용 포트
        if host.split(":")[0] not in ("localhost", "127.0.0.1"):
            return JSONResponse({"detail": "허용되지 않은 주소입니다."}, 403)
    elif req.url.path.startswith("/api/") and req.url.path != "/api/pair":
        if not secrets.compare_digest(req.cookies.get("k", "").encode(), KEY.encode()):
            return JSONResponse({"detail": "접속 코드가 필요합니다."}, 401)
    r = await nxt(req)
    if not req.url.path.startswith(("/api/", "/vendor/")):
        r.headers["Cache-Control"] = "no-cache"
    return r


def get(sid):
    s = songs.songs.get(sid)
    if not s:
        raise HTTPException(404, "곡을 찾을 수 없습니다.")
    return s


def brief(s):
    return {k: s.get(k) for k in ("id", "title", "artist", "duration", "status", "stage", "progress", "error", "rev",
                                  "upgrading", "upgrade_error", "bpm", "key", "created", "quality", "timing")}


class Url(BaseModel):
    url: str = Field(max_length=500)
    quality: str = Field("hq", pattern="^(hq|fast)$")


class Pair(BaseModel):
    key: str = Field(max_length=100)


class Export(BaseModel):
    gains: dict[str, tuple[float, float]]
    a: float = 0
    b: float | None = None
    format: str = Field("mp3", pattern="^(mp3|wav)$")
    name: str = Field("믹스", max_length=60)


@app.post("/api/pair")
def pair(p: Pair):
    now = time.time()
    _fails[:] = [t for t in _fails if now - t < 60]
    if len(_fails) >= 20:                                # 무작위 대입 방지
        raise HTTPException(429, "잘못된 시도가 많습니다. 1분 뒤 다시 해 주세요.")
    if not secrets.compare_digest(p.key.strip().encode(), KEY.encode()):
        _fails.append(now)
        raise HTTPException(401, "접속 코드가 맞지 않습니다.")
    r = JSONResponse({"ok": True})
    r.set_cookie("k", KEY, max_age=31536000, httponly=True, secure=True, samesite="strict")
    return r


@app.get("/api/connect")
def connect():
    import segno
    base = PUBLIC.read_text().strip() if PUBLIC.exists() else f"https://{lan_ip()}:{HTTPS}/"
    url = f"{base}#k={KEY}"
    return {"url": base, "public": PUBLIC.exists(), "code": KEY, "qr": segno.make(url, error="m").svg_data_uri(scale=6, border=2),
            "device": separate.device_name()}


@app.get("/api/songs")
def all_songs():
    return [brief(s) for s in sorted(songs.songs.values(), key=lambda s: -s["created"])]


@app.post("/api/songs")
def add(u: Url):
    try:
        return brief(songs.from_url(u.url, u.quality))
    except songs.UserError as e:
        raise HTTPException(400, str(e))


@app.post("/api/upload")
async def upload(file: UploadFile, quality: str = "hq"):
    if quality not in ("hq", "fast"):
        raise HTTPException(400, "잘못된 품질 값입니다.")
    tmp = tempfile.NamedTemporaryFile(delete=False, dir=DATA, suffix=".upload")
    size = 0
    with tmp:
        while b := await file.read(1 << 20):
            size += len(b)
            if size > 300 << 20:
                break
            tmp.write(b)
    if size > 300 << 20:
        Path(tmp.name).unlink()
        raise HTTPException(413, "300MB가 넘는 파일은 올릴 수 없습니다.")
    name = Path(file.filename or "내 파일").stem[:120]
    try:
        return brief(await run_in_threadpool(songs.from_file, Path(tmp.name), name, quality))
    except songs.UserError as e:
        raise HTTPException(429, str(e))


@app.get("/api/songs/{sid}")
def one(sid: str):
    return get(sid)


@app.get("/api/songs/{sid}/state")
def state(sid: str):
    return brief(get(sid))


@app.delete("/api/songs/{sid}")
def remove(sid: str):
    get(sid)
    songs.delete(sid)
    return {"ok": True}


@app.get("/api/songs/{sid}/seg/{rev}/{name}")
def seg(sid: str, rev: str, name: str):
    get(sid)
    st, _, i = name.removesuffix(".flac").partition("_")
    if rev not in ("fast", "hq") or st not in STEMS or not i.isdigit():
        raise HTTPException(404)
    p = songs.folder(sid) / rev / f"{st}_{int(i)}.flac"
    if not p.exists():
        raise HTTPException(404)
    return FileResponse(p, media_type="audio/flac", headers={"Cache-Control": "private, max-age=604800"})


def scored(sid, name):
    s = get(sid)
    if name not in STEMS or s["status"] != "ready":
        raise HTTPException(404)
    return s, songs.score(s, name)


@app.get("/api/songs/{sid}/score/{name}")
def score(sid: str, name: str):
    return scored(sid, name)[1]


@app.get("/api/songs/{sid}/midi/{name}")
def midi(sid: str, name: str):
    s, r = scored(sid, name)
    return Response(transcribe.midi(r["notes"], name, s["beats"]), media_type="audio/midi",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(s['title'])}-{name}.mid"})


@app.post("/api/songs/{sid}/export")
def export(sid: str, e: Export):
    s = get(sid)
    if s["status"] != "ready":
        raise HTTPException(409)
    x = songs.render(s, e.gains, e.a, e.b)
    if not x.size:
        raise HTTPException(400, "내보낼 소리가 없습니다.")
    fd, name = tempfile.mkstemp(suffix="." + e.format, dir=DATA)
    os.close(fd)                                         # 열어 두면 Windows에서 지워지지 않는다
    out = Path(name)
    audio.encode(x, out, ["-c:a", "libmp3lame", "-b:a", "320k"] if e.format == "mp3" else ["-c:a", "pcm_s16le"])
    return FileResponse(out, filename=f"{s['title']} ({e.name}).{e.format}", background=BackgroundTask(out.unlink))


@app.get("/api/songs/{sid}/practice")
def practice(sid: str):
    get(sid)
    p = songs.folder(sid) / "practice.json"
    return json.loads(p.read_text("utf8")) if p.exists() else {}


@app.put("/api/songs/{sid}/practice")
async def set_practice(sid: str, req: Request):
    get(sid)
    b = await req.body()
    if len(b) > 100_000:
        raise HTTPException(413)
    (songs.folder(sid) / "practice.json").write_text(json.dumps(json.loads(b), ensure_ascii=False), "utf8")
    return {"ok": True}


app.mount("/", StaticFiles(directory=WEB, html=True))
