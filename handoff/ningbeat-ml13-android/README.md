# NINGBeat 写谱算法交接包（ml13 / v9.2）

- 日期：2026-12-06
- 状态：端游发布版（与 `dist\NINGBeat-1.5.6-win64` 完全一致）

## 包内容

| 文件 | 说明 |
|---|---|
| `chartnet-infer.py` | 写谱推理 sidecar（唯一算法入口） |
| `models/chartnet.onnx` | 谱面生成模型（165ch 融合输入，opset 17，动态时长） |
| `models/vocalnet.onnx` | 人声起音/活跃模型（v9，RoFormer 干声目标重训，1398 首） |

## 版本演进（重要）

- **v9（模型）**：人声目标库从 demucs 换为 BS-RoFormer 干声批量生产（1398 首），曲库官方 Drama hard 端到端 F1@100ms 0.670 → 0.743
- **v9.1（门控）**：vact 门控/掩码阈值加绝对上限 0.5（`VACT_GATE_CAP`）。背景：v9 的 vact 校准后有大动态范围，原分位数相对阈值会把"电音处理人声"段整段错杀（Drama hook 实测 98% 帧被删）。**安卓端移植若改阈值逻辑，此上限必须保留**
- **v9.2（轨道均衡）**：轨道 = 音高质心软引导 + 近 4 秒占用惩罚 + 同轨 0.25s 密接重罚。四轨占比 19/28/31/22%，最长同轨连打 13→3

## 接口

```
python chartnet-infer.py --pcm <f32 mono 22050> --diff hard --model <chartnet.onnx> --out <谱面.json>
```

- 输入：PCM f32 单声道 22050Hz（渲染端先重采样）
- `--diff`：normal / hard（难度参数在 DIFF_CFG）
- 可选 `--vocal <stem.f32>`：外部人声 stem 门控（一般不用，默认走 vocalnet）
- 输出：stdout 一行 JSON 谱面；诊断日志走 stderr
- `vocalnet.onnx` 必须与 `--model` 同目录（sidecar 按此约定加载）

## 依赖

- Python 3.10+：numpy、scipy、onnxruntime（CPU 即可，桌面端 215s 歌推理 ~1.4s）
- ONNX 模型为 opset 17、动态 T 维；安卓端如用 onnxruntime-mobile / native 直接加载两个 onnx 自行编排亦可，注意复刻 `chartnet-infer.py` 中的后处理流水线顺序：P0 门控(cap 0.5) → P1 音节锚定 → P2 密度规划 → 拖音长条 → 轨道均衡 → 双押

## 已知基准

- 曲库官方音源 Drama hard：739 音（官方谱 750），F1@100ms 0.743，双押 5%，长条 ~30%
- 难度表：normal th=0.46 / hard th=0.36；双押只给整拍重音

## 禁改项（踩过坑的）

1. `VACT_GATE_CAP = 0.5`：删掉会复发"副歌没音块"
2. vocalnet.onnx 与 chartnet.onnx 必须同目录同名配套
3. 特征提取 N_FFT=1024 / HOP=256 / SR=22050 不可改（模型输入 163+2ch 依赖此配置）
4. 游戏内 ML_VER 每次改算法必须 +1（谱面缓存 key）
