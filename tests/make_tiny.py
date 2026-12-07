import base64, onnx
from onnx import helper, TensorProto, numpy_helper
import numpy as np
x = helper.make_tensor_value_info('x', TensorProto.FLOAT, [1, 2, 4])
y = helper.make_tensor_value_info('y', TensorProto.FLOAT, [1, 2, 4])
c = numpy_helper.from_array(np.ones((4,), dtype=np.float32), name='c')
node = helper.make_node('Add', ['x', 'c'], ['y'])
g = helper.make_graph([node], 'probe', [x], [y], [c])
m = helper.make_model(g, opset_imports=[helper.make_opsetid('', 17)])
m.ir_version = 8
onnx.checker.check_model(m)
b = m.SerializeToString()
print(len(b))
print(base64.b64encode(b).decode())
