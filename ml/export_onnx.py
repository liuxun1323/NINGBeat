"""ChartNet -> ONNX 导出（给 Electron 主进程 / Python sidecar 推理）。

动态长度输入 (1, T, 81)，opset 17（onnxruntime 1.22+ 兼容）。
"""
import os, sys, argparse
import torch

sys.path.insert(0, os.path.dirname(__file__))
from model import ChartNet

CKPT = os.path.join(os.path.dirname(__file__), "checkpoints")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--inch", type=int, default=163)
    ap.add_argument("--tag", default="", help="checkpoint 后缀，如 v8")
    args = ap.parse_args()

    ckpt = os.path.join(CKPT, "chartnet-%s.pt" % (args.tag or "main"))
    out = os.path.join(CKPT, "chartnet-%s.onnx" % (args.tag or "main"))
    pack = torch.load(ckpt, map_location="cpu")
    net = ChartNet(in_ch=args.inch)
    net.load_state_dict(pack["state"])
    net.eval()
    print("loaded", ckpt, "epoch", pack.get("epoch"), "metrics", pack.get("metrics"))

    dummy = torch.randn(1, 1024, args.inch)
    with torch.no_grad():
        torch.onnx.export(
            net, dummy, out,
            input_names=["feat"], output_names=["onset", "lane", "type"],
            dynamic_axes={"feat": {1: "T"}, "onset": {1: "T"}, "lane": {1: "T"}, "type": {1: "T"}},
            opset_version=17, dynamo=False,
        )
    # 校验
    import onnxruntime as ort
    sess = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
    x = torch.randn(1, 3000, args.inch)
    ref = net(x)
    outs = sess.run(None, {"feat": x.numpy()})
    for name, a, b in zip(["onset", "lane", "type"], outs, [ref["onset"], ref["lane"], ref["type"]]):
        d = float(abs(torch.from_numpy(a) - b).max())
        print(name, a.shape, "max diff vs torch: %.2e" % d)
    print("saved", out, "%.1fMB" % (os.path.getsize(out) / 1e6))


if __name__ == "__main__":
    main()
