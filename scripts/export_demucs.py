"""Demucs 6스템을 브라우저용 ONNX로 변환한다. STFT는 복소수라 빼고 자바스크립트가 맡는다.

입력 mix(1,2,343980), mag(1,4,2048,336) → 출력 spec(1,6,4,2048,336), wave(1,6,2,343980)
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from onnx_half import shrink
from server import config  # noqa: F401  모델 폴더 설정
import numpy as np
import onnxruntime as ort
import torch
from demucs.pretrained import get_model

net = get_model("htdemucs_6s").models[0].eval()
print(net.sources, float(net.segment))
L = int(net.segment * net.samplerate)
spec, mag_of = net._spec, net._magnitude


class Core(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.net = net

    def forward(self, mix, mag):
        keep = {}
        net._spec = lambda x: mag
        net._magnitude = lambda z: z
        net._mask = lambda z, m: m

        def grab(m, length=None):
            keep["m"] = m
            return torch.zeros(1)
        net._ispec = grab
        wave = net(mix)
        return keep["m"].reshape(1, 6, 4, 2048, -1), wave


torch.manual_seed(0)
mix = torch.randn(1, 2, L) * 0.1
mag = mag_of(spec(mix))
torch.backends.mha.set_fastpath_enabled(False)
out = ROOT / "web/models/demucs6.onnx"
with torch.no_grad():
    ref = Core()(mix, mag)
    torch.onnx.export(Core(), (mix, mag), str(out), input_names=["mix", "mag"], output_names=["spec", "wave"],
                      opset_version=17, dynamo=False, do_constant_folding=True)

shrink(out)
got = ort.InferenceSession(str(out), providers=["CPUExecutionProvider"]).run(None, {"mix": mix.numpy(), "mag": mag.numpy()})
for n, a, b in zip(("spec", "wave"), ref, got):
    a = a.numpy()
    print(n, a.shape, "SNR", round(float(10 * np.log10((a ** 2).sum() / ((a - b) ** 2).sum())), 1), "dB")
print(round(out.stat().st_size / 1e6, 1), "MB", sorted({n.op_type for n in m.graph.node}))
