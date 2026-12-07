import base64, os, glob, site, sys
TINY = "CAg6ZAoOCgF4CgFjEgF5IgNBZGQSBXByb2JlKhkIBBABQgFjShAAAIA/AACAPwAAgD8AAIA/WhcKAXgSEgoQCAESDAoCCAEKAggCCgIIBGIXCgF5EhIKEAgBEgwKAggBCgIIAgoCCARCBAoAEBE="
for sp in site.getsitepackages():
    for d in glob.glob(os.path.join(sp, "nvidia", "*", "bin")):
        os.add_dll_directory(d)
        print("dll", d, flush=True)
import onnxruntime as ort
print("ort", ort.__version__, flush=True)
so = ort.SessionOptions()
so.log_severity_level = 1
b = base64.b64decode(TINY + "=")
open("tiny.onnx", "wb").write(b)
try:
    s = ort.InferenceSession("tiny.onnx", sess_options=so, providers=["CUDAExecutionProvider"])
    print("PROVIDERS", s.get_providers(), flush=True)
except Exception as e:
    print("EXC", type(e).__name__, e, flush=True)
