# DiagLog 接线说明（给重写 PhiraActivity 的 agent）

只做一件事：在下列位置各加一行 `DiagLog.mark(...)`，**不要改任何现有逻辑**。
诊断页 `DiagActivity` 会按 tag 自动归集，文案格式照抄即可，不要二次发挥。

## 0. 前置（只做一次）

`PhiraActivity.java` 顶部加 import：

```java
import com.ningbeat.beat.DiagLog;
```

`onCreate` 第一行（`super.onCreate(...)` 之后）初始化：

```java
DiagLog.init(this);
```

---

## 1. `PhiraActivity.onCreate` 入口

**位置**：`onCreate(Bundle savedInstanceState)` 内，`super.onCreate(savedInstanceState);` 之后、`setContentView(...)` 之前。

**TAG**：`ACTIVITY`

```java
DiagLog.mark("ACTIVITY", "onCreate enter chartDir=" + chartDir
        + " autoplay=" + autoplay + " lyricsLen=" + (lyrics == null ? -1 : lyrics.length()));
```

> `chartDir / autoplay / lyrics` 取 intent 解析后的局部变量；还没解析就先记
> `"onCreate enter"`，变量在后一行补上。

---

## 2. `surfaceCreated`（TAG=`SURFACE`）

**位置**：内部类 `QuadSurface.surfaceCreated(SurfaceHolder holder)` 内，转发给
`QuadNative.surfaceOnSurfaceCreated(...)` **之前**。

```java
DiagLog.mark("SURFACE", "surfaceCreated");
```

---

## 3. `surfaceChanged`（TAG=`SURFACE`）

**位置**：`QuadSurface.surfaceChanged(SurfaceHolder holder, int format, int width, int height)`
内，转发给 `QuadNative.surfaceOnSurfaceChanged(...)` **之前**。

```java
DiagLog.mark("SURFACE", "surfaceChanged width=" + width + " height=" + height + " format=" + format);
```

---

## 4. `surfaceDestroyed`（TAG=`SURFACE`）

**位置**：`QuadSurface.surfaceDestroyed(SurfaceHolder holder)` 内，转发给
`QuadNative.surfaceOnSurfaceDestroyed(...)` **之前**。

```java
DiagLog.mark("SURFACE", "surfaceDestroyed");
```

> 若后续实现了 `redrawNeeded`，同位置补一条：
> `DiagLog.mark("SURFACE", "redrawNeeded");`

---

## 5. 调 `the_main()` 前后（TAG=`MARK`）

**位置**：进入原生主循环的那次调用前后（当前代码对应
`QuadNative.activityOnCreate(this);` 这一句；重写后以真正调用 `the_main` 的那行为准）。

**调用前**（紧挨着被调语句之前）：

```java
DiagLog.mark("MARK", "the_main enter");
```

**返回后**（被调语句返回之后；拿到返回码和错误信息就填进去）：

```java
// ret 为返回码（int/long），err 为错误信息字符串；没有就填 null
DiagLog.mark("MARK", "the_main ret=" + ret + " err=" + (err == null ? "null" : err));
```

### 格式约定（诊断页按这个解析，不要改写法）

- 结束那条必须包含子串 `the_main ret=`，后面跟返回码；`err=` 后跟错误信息。
- 抛异常时在 `catch` / `catch (Throwable t)` 里补一条：

```java
DiagLog.mark("MARK", "the_main ret=EXC err=" + t.getClass().getName() + ": " + t.getMessage());
```

> 诊断页取**最近一条**含 `the_main` 的 `MARK` 行展示；没有记录就显示「未记录」。

---

## 6. Oboe 音频流 打开 / 停止 / 报错（TAG=`AUDIO`）

Rust 侧日志拿不到时，只在 Java 侧能观测到的时间点留痕即可。

**打开音频流处**（初始化 / 重建 Oboe 流之后）：

```java
DiagLog.mark("AUDIO", "audio stream open");
```

**停止 / 销毁音频流处**：

```java
DiagLog.mark("AUDIO", "audio stream stop");
```

**打开失败 / 回调报错处**（catch 或 onError 回调里）：

```java
DiagLog.mark("AUDIO", "audio error: " + e.getClass().getName() + ": " + e.getMessage());
```

> 若重写后的壳里音频完全在原生侧、Java 侧没有挂接点，本节可以先不接；
> 等原生侧能回传事件后再补。

---

## 自检清单

- [ ] `import com.ningbeat.beat.DiagLog;` 已加
- [ ] `onCreate` 里 `DiagLog.init(this);`
- [ ] 3 条 `SURFACE`（created / changed / destroyed）位置都在转发原生之前
- [ ] `MARK` 两条：`the_main enter`、`the_main ret=<x> err=<y>`
- [ ] 音频点按需补 `AUDIO`
- [ ] 没有改动上述位置之外的任何代码
