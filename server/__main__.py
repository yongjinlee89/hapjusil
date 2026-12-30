"""python -m server — 이 PC는 http://localhost:8000, 휴대폰은 https://<PC주소>:8443"""
import asyncio
import datetime
import ipaddress
import sys

import uvicorn

from . import songs
from .app import HTTP, HTTPS, PUBLIC, TUNNEL, app, lan_ip
from .config import DATA


def cert():
    """마이크와 AudioWorklet은 HTTPS에서만 열리므로 이 PC용 인증서를 만든다."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    ip = lan_ip()
    c, k, mark = DATA / "cert.pem", DATA / "key.pem", DATA / "cert.ip"
    if c.exists() and k.exists() and mark.exists() and mark.read_text() == ip:
        return c, k
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "Stem practice (local)")])
    now = datetime.datetime.now(datetime.timezone.utc)
    crt = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
           .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
           .not_valid_after(now + datetime.timedelta(days=800))
           .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address(ip))]), False)
           .add_extension(x509.BasicConstraints(ca=False, path_length=None), True)
           .add_extension(x509.ExtendedKeyUsage([x509.ExtendedKeyUsageOID.SERVER_AUTH]), False)
           .sign(key, hashes.SHA256()))
    k.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    c.write_bytes(crt.public_bytes(serialization.Encoding.PEM))
    mark.write_text(ip)
    return c, k


for f in (sys.stdout, sys.stderr):             # 한글 Windows 콘솔에서 이모지 제목 출력 오류 방지
    f.reconfigure(encoding="utf-8", errors="replace")


async def main():
    c, k = cert()
    PUBLIC.unlink(missing_ok=True)             # 지난번에 창을 그냥 닫아 남은 주소
    songs.load_all()
    common = dict(log_level="warning", timeout_keep_alive=30)
    a = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=HTTP, **common))
    b = uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=HTTPS, ssl_certfile=str(c), ssl_keyfile=str(k), **common))
    t = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=TUNNEL, **common))
    print(f"PC:     http://localhost:{HTTP}\n휴대폰: PC 화면 오른쪽 위 '휴대폰 연결'의 QR 코드를 찍으세요 (https://{lan_ip()}:{HTTPS})", flush=True)
    await asyncio.gather(a.serve(), b.serve(), t.serve())


asyncio.run(main())
