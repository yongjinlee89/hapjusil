"""가중치만 16비트로 저장하고 불러올 때 32비트로 되돌린다(크기는 절반, 계산은 그대로)."""
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def shrink(path):
    m = onnx.load(str(path))
    casts, inits = [], []
    for t in m.graph.initializer:
        a = numpy_helper.to_array(t)
        if t.data_type == TensorProto.FLOAT and a.size > 256:
            inits.append(numpy_helper.from_array(a.astype(np.float16), t.name + "_h"))
            casts.append(helper.make_node("Cast", [t.name + "_h"], [t.name], to=TensorProto.FLOAT))
        else:
            inits.append(t)
    del m.graph.initializer[:]
    m.graph.initializer.extend(inits)
    nodes = list(m.graph.node)
    del m.graph.node[:]
    m.graph.node.extend(casts + nodes)
    onnx.save(m, str(path))
