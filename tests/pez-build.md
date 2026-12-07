# PezBuild 纯 JS 构建器说明（NING Beat → Phira RPE）

> 对照只读参考：`tools/phira-export.js`（桌面端，未改动）。
> 交付模块：`mobile-www/js/pez-build.js`；自测：`tests/pez-build-test.js`；实测结果：`tests/pez-build-result.txt`。
> 模块只产出两个字符串：`chartJson`（RPE 谱面 JSON）与 `infoYml`（info.yml）；ZIP/pez 打包由安卓原生 `java.util.zip` 完成。

## 1. 入口与输入

```js
PezBuild.build(chart, meta) -> { chartJson: string, infoYml: string }
```

- `chart`（analysis-core 产出）：
  - `notes: [{ t, x?, lane?, type, dur?, fake? }]`，`t` 单位秒；`x` 为自由坐标（RPE 单位，±675）；给了 `x` 就优先用 `x`，否则按 `lane` 换算。
  - `bpm`、`duration`（秒）、`lanes`（旧版兼容，默认 4）、`beats`（拍时间戳数组，乐句运动用）、`down`（起始拍索引）。
- `meta`：`{ name, artist, charter, level, difficulty, audioFile, coverFile, chartFile, tags, intro, diff? }`。
  - 模块内部把 `audioFile→audioName`、`coverFile→coverName`，与桌面端 `meta.audioName/coverName` 对齐；`chartFile` 默认 `chart.json`。

## 2. RPE 结构要点（chartJson）

顶层字段（与 Phira rpe.rs 解析结构一致）：

| 字段 | 含义 |
|---|---|
| `BPMList` | 节拍列表，`[{ bpm, startTime:[小节, 拍内分子, 分母] }]`；本模块只写一条，`startTime:[0,0,1]` |
| `META` | 谱面元信息：`RPEVersion:160`、`name`、`level`、`charter`、`composer`、`illustration/background`(曲绘)、`song`(音频)、`duration`、`id`、`offset:0` |
| `chartTime` | 固定 `0` |
| `judgeLineGroup` | `['Default']` |
| `judgeLineList` | 判定线数组；本模块只生成一条线 `Name:'NING AI Line'` |

判定线对象字段：`Group, Name, Texture, alphaControl, anchor:[0.5,0.5], bpmfactor, eventLayers, extended, notes, isCover, zOrder, attachUI, posControl, sizeControl, yControl`。

事件图层 `eventLayers[0]` 五组事件：`alphaEvents / moveXEvents / moveYEvents / rotateEvents / speedEvents`。

### 2.1 音块（notes）字段

| 字段 | 含义 / 取值 |
|---|---|
| `type` | 1=click（单点），2=hold（长按），3=flick（滑键），4=drag（拖拽） |
| `startTime` / `endTime` | 三元组 `[小节, 拍内分子, 分母=10000]`，由 `triple(beat)` 生成；hold 的 endTime 含 `dur` |
| `positionX` | X 坐标，保留两位小数；范围 ±675（RPE 宽 1350） |
| `above` | 固定 `1`（判定线上方） |
| `alpha` | 固定 `255` |
| `size` / `speed` | 固定 `1.0` |
| `yOffset` | 固定 `0.0` |
| `isFake` | `fake` 标记 → `1`，否则 `0` |
| `visibleTime` | 固定 `999999`（常显） |

### 2.2 判定线事件字段

`ev(startBeat, endBeat, start, end, easingType)` 生成：`bezier:0, bezierPoints:[0,0,0,0], easingLeft:0, easingRight:1, easingType, start, end, startTime:[…], endTime:[…], linkgroup:0`。
缓动：`LINEAR=1`，`SINE_INOUT=6`。

## 3. note 类型映射

| 输入 `type` | RPE `type` | 说明 |
|---|---|---|
| `click` / `tap`（旧版） | 1 | 单点 |
| `hold` | 2 | 长按；`dur ≤ 0.01` 秒时降级为 1（click） |
| `flick` | 3 | 滑键 |
| `drag` | 4 | 拖拽 |
| 未知/缺省 | 1 | 兜底为 click |

## 4. `x` 坐标换算

- 自由坐标：`Number.isFinite(note.x)` 时直接采用 `note.x`，四舍五入到 0.01。
- 旧版 lane 换算 `laneToX(lane, lanes)`：

  ```
  l = clamp(round(lane), 0, lanes-1)
  x = ((l + 0.5) / lanes - 0.5) * 2 * 0.78 * 675
  ```

  即 `lanes` 个键位铺在 ±0.78 屏宽（±526.5 RPE 单位）内居中排布。
- 时间到拍：`beatsOf(t, bpm) = t * bpm / 60`；note 的 `startTime` 由 `t * bpm / 60` 走 `triple` 得到。

## 5. 判定线事件生成规则（`buildLineEvents`）

1. **兜底（无乐句信息）**：`rotate/moveX` 各一条 0→0 直线；`moveY` 一条停在 `LINE_Y=-270` 的直线；`speedEvents` 一条流速 `NOTE_SPEED=10`；`alphaEvents` 一条 255 常显。
2. **乐句运动**（需 `chart.beats.length ≥ 8` 且 `notes.length ≥ 16`）：
   - 以 `down` 所在拍为起点，每 8 拍一个乐句；统计每拍密度，全曲均值 ×1.25 且 >0.8 判为热句。
   - 引导段（第 0 拍到首乐句）平放基准位；热句：前 4 拍 `rotate` 0→±5°、`moveY` `-270→-230`（抬升 40），后 4 拍回到 0；冷热交替左右换向。冷句：整段平放基准位。
   - 末乐句结束后直线保持到 `END_BEAT=9999999`；事件首尾相接、不重叠。
3. 不满足乐句条件时，判定线平放底线、不做密度起伏。

## 6. info.yml 字段

固定顺序产出：`id/uploader/name/difficulty/level/charter/composer/illustrator/chart/format:rpe/music/illustration/unlockVideo/previewStart/previewEnd/aspectRatio/backgroundDim/lineLength/offset/tip/tags/intro/holdPartialCover/created/updated/chartUpdated`。

- `difficulty`：数值（`meta.difficulty` 优先，否则按 `meta.diff` 取 `DIFF_META`：normal 7.0 / hard 11.0 / expert 14.0 / relax 2.0）。
- `level`：字符串（如 `IN Lv.13`）；`name/level/charter/composer/illustrator/intro` 经 `JSON.stringify` 做 YAML 字符串转义。
- `tags`：取 `meta.tags`，缺省 `['ai-generated','ning-beat']`。

## 7. 与桌面端真实样本对拍结论

样本：`tests/out-chart/chart.json`（61 note，bpm 126，duration 30）+ `info.yml`。

- **字段名 / 层级 / 类型：完全一致**，无缺失字段；`info.yml` 键集合一致。
- 我方多出的字段均为源码当前版本自带、Phira 解析时忽略未知字段：事件里的 `linkgroup:0`、`alphaControl` 两条 alpha 事件。
- **取值差异（样本为旧版导出，属版本漂移，非结构问题）**：

| 位置 | 样本（旧版） | 当前源码 / 我方 | 原因 |
|---|---|---|---|
| `alphaControl` | 空数组 | 两条 `{alpha:1, easing:1, x}` 事件 | 当前源码写法：两条 alpha=1 事件等价于"默认" |
| `speedEvents` | 空数组 | 一条流速 10 事件 | 旧版未写流速；当前源码补 `NOTE_SPEED=10`，否则判定线高度恒 0、音块不下落 |
| `moveYEvents` start/end | 0 / 0 | -270 / -270 | 当前源码用 `LINE_Y=-270` 原版底线高度 |
| `rotateEvents` | 空数组 | 一条 0→0 事件 | 当前源码兜底生成一条旋转事件 |
| note `visibleTime` | 1 | 999999 | 当前源码固定常显值 |
| note `size/speed` | 1 | 1.0 | JSON 序列化后同为 `1`，无实际差异 |
| `BPMList.bpm` / `META.duration` / note 坐标与数量 | 126 / 30 / 61 | 128 / 60 / 30 | 测试用合成谱面，数据不同，非结构差异 |

## 8. 已知限制

1. **单判定线**：只生成一条 `Default` 线，不支持多判定线 / 多图层复合谱面。
2. **note 类型降级**：未知类型兜底 click；hold 时长不足 0.01 秒降级 click；不支持 flick/drag 的长按变体。
3. **坐标模型**：优先自由坐标 `x`；旧版 `lane` 仅按 4 轨兼容换算，不读谱面内动态键位变化。
4. **乐句运动依赖输入**：缺 `beats` 数组或 note 少于 16 时，判定线平放，不做密度起伏。
5. **固定视觉参数**：`size/speed/above/yOffset/visibleTime/anchor/bpmfactor` 均为源码固定值，未对外开放配置。
6. **不处理音频/曲绘/打包**：模块不读文件、不校验音频格式；`.pez` 内的音频、曲绘与 ZIP 封装由原生层负责（契约第 4 节字节代理、安卓 `java.util.zip`）。
7. **时间轴**：`offset` 固定 0；不支持多 BPM 段与变速。
8. **`isFake`**：仅透传输入 `fake` 标记，不做假音符玩法判定。

## 9. 自测复现

```
node E:\NINGBeat\tests\pez-build-test.js
```

无 npm 依赖；17 条断言全绿（解析、note 数量与类型映射、info.yml 字段、RPE 字段集合对拍、info.yml 键集合对拍）。
