# 检查 HT-Demucs ONNX 图：算子统计 + ConstantOfShape 节点（WebGPU EP 不支持）的输入是否常量
import sys, collections
import onnx
from onnx import numpy_helper
path = sys.argv[1] if len(sys.argv) > 1 else r'..\models\htdemucs_fp16weights.onnx'
m = onnx.load(path)
g = m.graph
inits = {t.name: t for t in g.initializer}
cnt = collections.Counter(n.op_type for n in g.node)
print('opset', [(o.domain, o.version) for o in m.opset_import])
print('nodes', len(g.node), 'inits', len(g.initializer))
print('ops:', ', '.join(f'{k}={v}' for k, v in cnt.most_common()))
for n in g.node:
    if n.op_type in ('ConstantOfShape', 'Constant', 'Expand', 'Range', 'NonZero', 'Where', 'ScatterND', 'If', 'Loop', 'Trilu', 'Einsum'):
        info = []
        for i in n.input:
            t = inits.get(i)
            if t is not None:
                info.append(f'{i}=INIT{list(t.dims)}:{t.data_type}')
            else:
                info.append(f'{i}=dyn')
        attrs = {a.name: onnx.helper.get_attribute_value(a) for a in n.attribute}
        print(f'  {n.op_type} {n.name} inputs=[{", ".join(info)}] outputs={list(n.output)} attrs={ {k: (v if not hasattr(v, "dims") else list(v.dims)) for k, v in attrs.items()} }')
