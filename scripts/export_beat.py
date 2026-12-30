"""Beat This 소형 모델을 브라우저용 ONNX로 변환한다. 입력은 로그 멜(1,1500,128)."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from onnx_half import shrink
from server import config  # noqa: F401
import numpy as np
import onnxruntime as ort
import torch
from beat_this.inference import load_model

net = load_model("small0", "cpu").eval()


class Core(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.net = net

    def forward(self, mel):
        r = self.net(mel)
        return r["beat"], r["downbeat"]


torch.manual_seed(0)
x = torch.rand(1, 1500, 128) * 4
out = ROOT / "web/models/beat.onnx"
with torch.no_grad():
    ref = Core()(x)
    torch.onnx.export(Core(), x, str(out), input_names=["mel"], output_names=["beat", "downbeat"], opset_version=17, dynamo=False)
shrink(out)
got = ort.InferenceSession(str(out), providers=["CPUExecutionProvider"]).run(None, {"mel": x.numpy()})
for a, b in zip(ref, got):
    print(a.shape, "최대 차이", float(np.abs(a.numpy() - b).max()))
print(round(out.stat().st_size / 1e6, 1), "MB")
