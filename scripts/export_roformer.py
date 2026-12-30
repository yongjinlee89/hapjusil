"""BS-RoFormer SW를 브라우저용 ONNX로 변환한다: python scripts/export_roformer.py

62개 대역을 하나씩 도는 원본 대신 같은 크기의 대역을 묶어 한 번에 계산해, WebGPU 연산 수를 크게 줄인다.
입력 spec(T,4100): 프레임마다 [주파수][좌우][실수,허수], 출력 mask(6,T,4100): 같은 순서. STFT와 곱셈은 자바스크립트가 맡는다.
그래픽 메모리를 아끼려고 반정밀도(fp16)로 계산하고, GitHub의 파일당 100MB 제한 때문에 8조각으로 나눠 저장한다.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import numpy as np
import torch
import torch.nn as nn
from server import separate

T, PARTS = 345, 8                                                                  # 4초, web/worker.js의 HQ_PARTS
OUT = ROOT / "web/models/roformer.onnx"
GROUPS = [(24, 8), (12, 16), (8, 48), (8, 96), (8, 192), (1, 512), (1, 516)]      # (대역 수, 대역당 입력 크기)


class Rms(torch.autograd.Function):
    @staticmethod
    def forward(ctx, x, g):
        return x / x.pow(2).mean(-1, keepdim=True).add(1e-12).sqrt() * g

    @staticmethod
    def symbolic(g, x, w):
        return g.op("SimplifiedLayerNormalization", x, w, axis_i=-1, epsilon_f=1e-12, stash_type_i=1).setType(x.type())


class Attn(nn.Module):
    def __init__(self, m, n):
        super().__init__()
        self.g = m.norm.gamma
        w = m.to_qkv.weight.detach().reshape(3, 8, 64, 256)                        # 회전 쌍을 앞뒤 절반으로 모아 재배열을 없앤다
        w = torch.cat([w[:, :, 0::2], w[:, :, 1::2]], 2).reshape(1536, 256)
        o = m.to_out[0].weight.detach().reshape(256, 8, 64)
        self.qkv = nn.Parameter(w.T.contiguous())
        self.out = nn.Parameter(torch.cat([o[:, :, 0::2], o[:, :, 1::2]], 2).reshape(256, 512).T.contiguous())
        self.gate = m.to_gates
        f = torch.arange(n)[:, None].float() * m.rotary_embed.freqs.detach().float()[None]
        self.register_buffer("c", f.cos()[None, None]); self.register_buffer("s", f.sin()[None, None])

    def rot(self, x):
        a, b = x.split(32, 3)
        return torch.cat([a * self.c - b * self.s, b * self.c + a * self.s], 3)

    def forward(self, x):
        b, n, _ = x.shape
        x = Rms.apply(x, self.g)
        q, k, v = (x @ self.qkv).split(512, 2)
        q, k, v = (y.reshape(b, n, 8, 64).transpose(1, 2) for y in (q, k, v))
        a = (self.rot(q) * 0.125) @ self.rot(k).transpose(2, 3)
        y = a.softmax(3) @ v
        y = y * self.gate(x).sigmoid().transpose(1, 2).reshape(b, 8, n, 1)
        return y.transpose(1, 2).reshape(b, n, 512) @ self.out


class Block(nn.Module):
    def __init__(self, m, n):
        super().__init__()
        (at, ff), = m.layers
        self.at, self.g, self.a, self.b = Attn(at, n), ff.net[0].gamma, ff.net[1], ff.net[4]

    def forward(self, x):
        x = x + self.at(x)
        return x + self.b(nn.functional.gelu(self.a(Rms.apply(x, self.g))))


class Core(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.blocks = nn.ModuleList(nn.ModuleList([Block(t, T), Block(f, 62)]) for t, f in m.layers)
        self.gf = m.final_norm.gamma
        P = lambda ts: nn.Parameter(torch.stack([t.detach() for t in ts]).contiguous())
        self.ig, self.iw, self.ib = nn.ParameterList(), nn.ParameterList(), nn.ParameterList()
        i = 0
        for n, _ in GROUPS:
            fs = m.band_split.to_features[i:i + n]; i += n
            self.ig.append(nn.Parameter(P([f[0].gamma for f in fs])[:, None]))
            self.iw.append(P([f[1].weight.T for f in fs])); self.ib.append(nn.Parameter(P([f[1].bias for f in fs])[:, None]))
        self.w1, self.b1, self.w2, self.b2 = nn.ParameterList(), nn.ParameterList(), nn.ModuleList(), nn.ModuleList()
        for e in m.mask_estimators:
            ls = [f[0] for f in e.to_freqs]
            self.w1.append(P([q[0].weight.T for q in ls])); self.b1.append(nn.Parameter(P([q[0].bias for q in ls])[:, None]))
            w, b, i = nn.ParameterList(), nn.ParameterList(), 0
            for n, _ in GROUPS:
                w.append(P([q[2].weight.T for q in ls[i:i + n]])); b.append(nn.Parameter(P([q[2].bias for q in ls[i:i + n]])[:, None])); i += n
            self.w2.append(w); self.b2.append(b)

    def forward(self, spec):
        xs, p = [], 0
        for (n, d), g, w, b in zip(GROUPS, self.ig, self.iw, self.ib):
            x = spec[:, p:p + n * d].reshape(T, n, d).transpose(0, 1); p += n * d
            x = x.float(); x = x / (x.pow(2).mean(2, keepdim=True) + 1e-24).sqrt() * g.float()   # 대역마다 배율이 달라 풀어 쓴다
            xs.append((x @ w.float() + b.float()).to(w.dtype))
        x = torch.cat(xs, 0)                                                       # (62,T,256)
        for t, f in self.blocks:
            x = t(x).transpose(0, 1)
            x = f(x).transpose(0, 1)
        x = Rms.apply(x, self.gf)
        out = []
        for w1, b1, w2, b2 in zip(self.w1, self.b1, self.w2, self.b2):
            h, ms, i = torch.tanh(x @ w1 + b1), [], 0
            for (n, d), w, b in zip(GROUPS, w2, b2):
                a, g = (h[i:i + n] @ w + b).split(d, 2); i += n
                ms.append((a * g.sigmoid()).transpose(0, 1).reshape(T, n * d))
            out.append(torch.cat(ms, 1))
        return torch.stack(out).float()


m = separate._load_best().cpu().float()
core = Core(m).eval()
L = 512 * (T - 1)
torch.manual_seed(0)
t = torch.arange(L) / 44100
x = torch.stack([0.2 * torch.sin(2 * np.pi * 110 * t) + 0.05 * torch.randn(L), 0.1 * torch.sin(2 * np.pi * 330 * t) + 0.05 * torch.randn(L)])
z = torch.view_as_real(torch.stft(x, 2048, 512, window=torch.hann_window(2048), return_complex=True))      # (2,1025,T,2)
spec = z.permute(2, 1, 0, 3).reshape(T, 4100)
with torch.inference_mode():
    ref = m(x[None])[0]
    q = torch.view_as_complex(core(spec).reshape(6, T, 1025, 2, 2).contiguous()) * torch.view_as_complex(z.permute(2, 1, 0, 3).contiguous())
    got = torch.istft(q.permute(0, 3, 2, 1).reshape(12, 1025, T), 2048, 512, window=torch.hann_window(2048)).reshape(6, 2, -1)
print("원본과 차이", round(float(10 * torch.log10((ref ** 2).sum() / ((ref - got) ** 2).sum())), 1), "dB")
core.half().cuda(); spec = spec.cuda()                                             # CPU는 반정밀도 계산이 매우 느리다
with torch.no_grad():
    torch.onnx.export(core, spec, str(OUT), input_names=["spec"], output_names=["mask"], opset_version=17, dynamo=False)
b = OUT.read_bytes(); n = -(-len(b) // PARTS); OUT.unlink()
for i in range(PARTS):
    Path(f"{OUT}.{i}").write_bytes(b[i * n:(i + 1) * n])
print(round(len(b) / 1e6, 1), "MB")
