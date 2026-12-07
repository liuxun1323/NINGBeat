package com.ningbeat.phira;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;
import android.util.SparseLongArray;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.Window;
import android.view.WindowManager.LayoutParams;
import android.view.inputmethod.InputMethodManager;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import quad_native.QuadNative;

/**
 * Fullscreen landscape activity hosting the native Phira/miniquad surface.
 * Lifecycle and surface callbacks are forwarded to {@link QuadNative}.
 */
public class PhiraActivity extends Activity {

    public static final String EXTRA_CHART_DIR = "chart_dir";
    public static final String EXTRA_AUTOPLAY = "autoplay";
    public static final String EXTRA_LYRICS = "lyrics";
    public static final String EXTRA_TITLE = "title";

    private static final String TAG = "PhiraActivity";

    private QuadSurface view;
    private String resultPath;
    private File traceFile;
    // 原生 ndk-context 在一个进程内只能初始化一次；重复 initializeContext 会在
    // 原生侧 assert 中止。参考壳在 onDestroy 里 releaseContext 释放后才允许重挂。
    private static volatile boolean contextAttached = false;

    // 游戏结束回调模型：内核对局结束写 NINGBEAT_RESULT 后 should_exit 退出主循环，
    // 进程存活、UI 线程 activityOnCreate 早已返回。宿主必须自己轮询结果文件，
    // setResult + finish，最后结束 :phira 进程（对齐外部验证包的结构）。
    private static final long SURFACE_TIMEOUT_MS = 20000;
    private static final long RESULT_POLL_MS = 150;

    // V28 内核看门狗：内核 .so 预编译无法修复的内部缺陷（worker 线程 panic、偶发
    // 主线程 unwrap panic、加载协程卡死）会让 surface 一直挂着黑屏且结果永远不来。
    // 这里监听内核日志文件：致命 panic / 日志停更 / 加载超时 三种情况立即回传错误并
    // 结束对局，让 WebView 侧拿到回调（复用 V27 自动重开），杜绝无限黑屏。
    // V32 修正：内核日志按 UTC 日期轮转、由独立 log-writer 线程异步落盘，曾出现
    // 「游戏仍在渲染但日志停止增长」被误判为内核无响应而强退正常对局（测试者录屏
    // 证实，toast=内核长时间无响应）。现改为：日志文件按最近修改时间选取（消除
    // UTC/本地日期错位与轮转错位），日志停更时用本进程 CPU 时间（/proc/self/stat
    // 的 utime+stime）做二次确认——CPU 仍在推进说明内核活着只是日志坏了，不杀局；
    // CPU 也冻结 45 秒才判死。
    private static final long LOG_POLL_MS = 3000;
    private static final long LOG_STALL_TIMEOUT_MS = 45000;
    private static final long LOAD_TIMEOUT_MS = 60000;
    private static final int LOG_TAIL_CHARS = 1200;
    private boolean activityPausedBySystem = false;
    private boolean logWatchStarted = false;
    private boolean kernelFpsSeen = false;
    private long surfaceAtMs = 0;
    private long lastLogGrowAtMs = 0;
    private long lastLogReadOffset = -1;
    private String logTailCarry = "";
    private String watchedLogPath = null;
    private long lastCpuTicks = -1;
    private long lastCpuChangeAtMs = 0;
    private Runnable logWatchRunnable;
    private volatile boolean surfaceSeen = false;
    private volatile boolean resultDelivered = false;
    private boolean finishing = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable pollRunnable;

    private void trace(String msg) {
        try {
            if (traceFile == null) {
                traceFile = new File(getFilesDir(), "nb-trace.log");
            }
            StringBuilder line = new StringBuilder();
            line.append(System.currentTimeMillis()).append(" ").append(msg).append("\n");
            try (FileOutputStream fos = new FileOutputStream(traceFile, true)) {
                fos.write(line.toString().getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
        }
    }

    private void traceThrowable(String stage, Throwable t) {
        StringBuilder sb = new StringBuilder(stage).append(" -> ")
                .append(t.getClass().getName()).append(": ").append(t.getMessage());
        for (StackTraceElement el : t.getStackTrace()) {
            sb.append("\n    at ").append(el);
        }
        trace(sb.toString());
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(LayoutParams.FLAG_KEEP_SCREEN_ON);

        Intent intent = getIntent();
        String chartDir = intent.getStringExtra(EXTRA_CHART_DIR);
        boolean autoplay = intent.getBooleanExtra(EXTRA_AUTOPLAY, false);
        String lyrics = intent.getStringExtra(EXTRA_LYRICS);

        String dataPath = getFilesDir().getAbsolutePath();
        String tempDir = getCacheDir().getAbsolutePath();
        trace("onCreate start dataPath=" + dataPath + " tempDir=" + tempDir
                + " chartDir=" + chartDir + " autoplay=" + autoplay
                + " lyricsLen=" + (lyrics == null ? -1 : lyrics.length()));

        // 与官方参考壳一致：先 setContentView，再下发数据/临时目录/DPI，
        // 然后挂接原生上下文，最后阻塞进入原生主循环。
        view = new QuadSurface(this);
        setContentView(view);

        try {
            QuadNative.setDataPath(dataPath);
            trace("setDataPath ok");
        } catch (Throwable t) {
            traceThrowable("setDataPath", t);
        }
        try {
            QuadNative.setTempDir(tempDir);
            trace("setTempDir ok");
        } catch (Throwable t) {
            traceThrowable("setTempDir", t);
        }
        try {
            QuadNative.setDpi((int) Math.min(
                    getResources().getDisplayMetrics().xdpi,
                    getResources().getDisplayMetrics().ydpi));
            trace("setDpi ok");
        } catch (Throwable t) {
            traceThrowable("setDpi", t);
        }

        if (!contextAttached) {
            try {
                QuadNative.initializeContext(this);
                trace("initializeContext ok");
            } catch (Throwable t) {
                traceThrowable("initializeContext", t);
            }
            contextAttached = true;
        } else {
            trace("initializeContext skipped (already attached)");
        }

        try {
            QuadNative.setNingEnv("NINGBEAT_CHART", chartDir);
            trace("setNingEnv NINGBEAT_CHART=" + chartDir);
        } catch (Throwable t) {
            traceThrowable("setNingEnv CHART", t);
        }
        // Phira 默认「双击暂停」（doubleClickToPause=true），单击只会记为第一次点击，
        // 表现为暂停键经常点不动。壳内固定改为单击暂停；只改这一项，其余设置保持原样。
        applySingleClickPause();
        applyScreenRatio();

        try {
            QuadNative.setNingEnv("NINGBEAT_AUTOPLAY", autoplay ? "1" : "0");
            trace("setNingEnv AUTOPLAY=" + autoplay);
        } catch (Throwable t) {
            traceThrowable("setNingEnv AUTOPLAY", t);
        }

        File lyricsFile = new File(chartDir, "lyrics.json");
        writeFile(lyricsFile, lyrics == null ? "[]" : lyrics);
        try {
            QuadNative.setNingEnv("NINGBEAT_LYRICS", lyricsFile.getAbsolutePath());
            trace("setNingEnv LYRICS=" + lyricsFile.getAbsolutePath());
        } catch (Throwable t) {
            traceThrowable("setNingEnv LYRICS", t);
        }

        resultPath = new File(getFilesDir(), "ningbeat-result.json").getAbsolutePath();
        File resultFile = new File(resultPath);
        if (resultFile.exists()) {
            resultFile.delete();
        }
        try {
            QuadNative.setNingEnv("NINGBEAT_RESULT", resultPath);
            QuadNative.setNingEnv("NINGBEAT_SKIN", "1");
            trace("setNingEnv RESULT/SKIN ok");
        } catch (Throwable t) {
            traceThrowable("setNingEnv RESULT", t);
        }

        // 校验谱面目录内关键文件是否就位。
        File chartDirFile = new File(chartDir);
        String[] chartNames = chartDirFile.list();
        trace("chart dir exists=" + chartDirFile.exists()
                + " chart.json=" + new File(chartDirFile, "chart.json").exists()
                + " info.yml=" + new File(chartDirFile, "info.yml").exists()
                + " entries=" + (chartNames == null ? "null" : String.join(",", chartNames)));

        // Blocks on the UI thread until the native game loop finishes,
        // matching the reference miniquad Android shell.
        try {
            QuadNative.activityOnCreate(this);
            trace("activityOnCreate returned normally");
        } catch (Throwable t) {
            traceThrowable("activityOnCreate", t);
        }

        trace("filesDir tree after native:");
        logTree(getFilesDir(), "  ");
        // 读回原生侧可能写出的 Phira 日志文件内容。
        File nativeLogs = new File(dataPath, "data/logs");
        if (nativeLogs.isDirectory()) {
            File[] lf = nativeLogs.listFiles();
            if (lf != null) {
                for (File f : lf) {
                    trace("native log file: " + f.getName() + " size=" + f.length());
                    try {
                        byte[] b = Files.readAllBytes(f.toPath());
                        String content = new String(b, StandardCharsets.UTF_8);
                        int cut = Math.min(content.length(), 4000);
                        trace("--- " + f.getName() + " ---\n" + content.substring(0, cut));
                    } catch (Exception e) {
                        trace("cannot read " + f.getName() + ": " + e);
                    }
                }
            }
        } else {
            trace("no native logs dir at " + nativeLogs.getAbsolutePath());
        }

        String result = null;
        File rf = new File(resultPath);
        if (rf.exists()) {
            try {
                result = new String(Files.readAllBytes(rf.toPath()), StandardCharsets.UTF_8).trim();
            } catch (Exception e) {
                Log.w(TAG, "cannot read result file", e);
                result = null;
            }
        }
        if (result != null && !result.isEmpty()) {
            // activityOnCreate 返回时若结果文件已存在（罕见，正常由轮询覆盖），
            // 直接回传，不再挂看门狗。
            trace("result file already present at onCreate end");
            deliverResult();
        } else {
            // 正常路径：不 finish。等 surface 回调 + 结果轮询来收尾。
            startWatchdog();
            startResultPolling();
        }
        trace("onCreate done, waiting for native lifecycle");
    }

    // ------------------------------------------------------------------
    // 看门狗 / 结果轮询 / 回传

    void onSurfaceSeen() {
        surfaceSeen = true;
        long now = SystemClock.uptimeMillis();
        surfaceAtMs = now;
        lastLogGrowAtMs = now;
        startKernelLogWatch();
        mark("SURFACE", "surfaceSeen=true");
    }

    // ------------------------------------------------------------------
    // V28 内核日志看门狗

    private File kernelLogFile() {
        File dir = new File(getFilesDir(), "data/logs");
        // V32：内核日志文件名按 UTC 日期生成，与本地时区日期可能差一天；轮转时
        // 还会出现 watched 文件被切换。这里不按“今天”猜文件名，而是取最近修改
        // 的 phira.*.log（正在写入的文件 mtime 一直刷新，必然最新）。
        File best = null;
        File[] files = dir.listFiles((d, name) -> name.startsWith("phira.") && name.endsWith(".log"));
        if (files != null) {
            for (File f : files) {
                if (best == null || f.lastModified() > best.lastModified()) best = f;
            }
        }
        if (best != null) return best;
        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());
        return new File(dir, "phira." + today + ".log");
    }

    /** 本进程 utime+stime（时钟滴答）。内核（native 主循环）与本 activity 同进程，
     *  CPU 推进说明渲染主循环还活着。读取失败返回 -1。 */
    private long kernelCpuTicks() {
        try {
            byte[] buf = new byte[2048];
            int n;
            try (java.io.FileInputStream in = new java.io.FileInputStream("/proc/self/stat")) {
                n = in.read(buf);
            }
            if (n <= 0) return -1;
            String s = new String(buf, 0, n, StandardCharsets.UTF_8);
            int close = s.lastIndexOf(')');
            if (close < 0) return -1;
            String[] parts = s.substring(close + 2).split("\\s+");
            // parts[0]=state(3)，utime=field14→parts[11]，stime=field15→parts[12]
            if (parts.length < 13) return -1;
            return Long.parseLong(parts[11]) + Long.parseLong(parts[12]);
        } catch (Throwable t) {
            return -1;
        }
    }

    private void startKernelLogWatch() {
        if (logWatchStarted) return;
        logWatchStarted = true;
        logWatchRunnable = new Runnable() {
            @Override
            public void run() {
                if (resultDelivered) return;
                if (!activityPausedBySystem) {
                    checkKernelLog();
                }
                if (!resultDelivered) {
                    mainHandler.postDelayed(this, LOG_POLL_MS);
                }
            }
        };
        mainHandler.postDelayed(logWatchRunnable, LOG_POLL_MS);
    }

    private void checkKernelLog() {
        try {
            long now = SystemClock.uptimeMillis();
            File f = kernelLogFile();
            String path = f.getAbsolutePath();
            if (!path.equals(watchedLogPath)) {
                // V32：文件被轮转/日期切换/首次观察——从接近文件尾的位置开始，
                // 避免把旧会话的历史 PANIC 当成本局致命崩溃；切换算一次活动。
                watchedLogPath = path;
                long cur = f.isFile() ? f.length() : 0;
                lastLogReadOffset = Math.max(cur - 512, 0);
                logTailCarry = "";
                lastLogGrowAtMs = now;
            }
            long len = f.isFile() ? f.length() : 0;
            if (lastLogReadOffset < 0) {
                // 首次只观察本会话开始之后的新内容，避免误判历史 panic。
                lastLogReadOffset = Math.max(len - 512, 0);
                logTailCarry = "";
            }
            if (len < lastLogReadOffset) {
                // V32：日志被截断（轮转复用/清理）。重同步到文件尾，不算停更。
                lastLogReadOffset = Math.max(len - 512, 0);
                logTailCarry = "";
                lastLogGrowAtMs = now;
            }
            if (len > lastLogReadOffset) {
                String fresh;
                java.io.RandomAccessFile raf = new java.io.RandomAccessFile(f, "r");
                try {
                    raf.seek(lastLogReadOffset);
                    byte[] buf = new byte[(int) (len - lastLogReadOffset)];
                    raf.readFully(buf);
                    fresh = new String(buf, StandardCharsets.UTF_8);
                } finally {
                    raf.close();
                }
                lastLogReadOffset = len;
                lastLogGrowAtMs = now;
                String window = (logTailCarry + fresh).replace('\0', ' ');
                if (logTailCarry.length() > LOG_TAIL_CHARS) {
                    logTailCarry = window.substring(window.length() - LOG_TAIL_CHARS);
                } else {
                    logTailCarry = window;
                }
                if (!kernelFpsSeen && window.contains("INFO phira: FPS ")) {
                    kernelFpsSeen = true;
                    mark("LOGWATCH", "kernel entered game loop (FPS seen)");
                }
                // 逐个检查 PANIC 块：已知无害的是 prpr-macroquad exec.rs:52 的 worker 唤醒
                // panic（进程或循环自己恢复）；其它任何 panic 都按致命处理并立即退出对局。
                int idx = 0;
                while ((idx = window.indexOf("PANIC:", idx)) >= 0) {
                    int end = Math.min(window.length(), idx + 420);
                    String block = window.substring(idx, end);
                    if (!block.contains("prpr-macroquad")) {
                        mark("LOGWATCH", "fatal kernel panic: " + block.replace('\n', ' '));
                        deliverError("内核崩溃（panic），已自动退出对局，请重试");
                        return;
                    }
                    idx += 6;
                }
            }
            if (!kernelFpsSeen && now - surfaceAtMs > LOAD_TIMEOUT_MS) {
                mark("LOGWATCH", "load timeout: no FPS within " + LOAD_TIMEOUT_MS + "ms");
                deliverError("谱面加载超时（内核 " + (LOAD_TIMEOUT_MS / 1000) + " 秒未进入对局），请重试");
                return;
            }
            if (now - lastLogGrowAtMs > LOG_STALL_TIMEOUT_MS) {
                // V32：日志停更不再直接判死。先看 CPU——内核仍在渲染（utime+stime
                // 推进）说明只是日志线程/落盘坏了，游戏本身正常，继续观察不杀局；
                // CPU 也冻结超过 45 秒才判定内核真正挂死。
                long cpu = kernelCpuTicks();
                if (cpu >= 0) {
                    if (lastCpuTicks < 0) {
                        lastCpuTicks = cpu;
                        lastCpuChangeAtMs = now;
                        return;
                    }
                    if (cpu > lastCpuTicks) {
                        lastCpuTicks = cpu;
                        lastCpuChangeAtMs = now;
                        trace("LOGWATCH log stalled " + (now - lastLogGrowAtMs)
                                + "ms but kernel still rendering (cpu=" + cpu + "), keep watching");
                        return;
                    }
                    if (now - lastCpuChangeAtMs <= LOG_STALL_TIMEOUT_MS) {
                        return; // CPU 尚在窗口内推进过，再等等
                    }
                }
                mark("LOGWATCH", "kernel stalled: log " + (now - lastLogGrowAtMs)
                        + "ms, cpu " + (lastCpuChangeAtMs > 0 ? (now - lastCpuChangeAtMs) + "ms" : "n/a"));
                deliverError("内核长时间无响应，已自动退出对局，请重试");
                return;
            }
        } catch (Throwable t) {
            traceThrowable("logwatch", t);
        }
    }

    private void mark(String tag, String msg) {
        Log.i(tag, msg);
        trace(tag + " " + msg);
    }

    /** surface 20 秒未出现：判定内核没起来，带 error 回传并结束。 */
    private void startWatchdog() {
        mainHandler.postDelayed(() -> {
            if (!surfaceSeen && !resultDelivered) {
                trace("watchdog: no surface within " + SURFACE_TIMEOUT_MS + "ms");
                deliverError("对局未开始：surface 20 秒未出现（内核未起来，见诊断页 the_main/SURFACE）");
            }
        }, SURFACE_TIMEOUT_MS);
    }

    /** 每 800ms 查一次结果文件；对局结束内核写完后回传并 finish。 */
    private void startResultPolling() {
        pollRunnable = new Runnable() {
            @Override
            public void run() {
                if (resultDelivered) return;
                try {
                    File f = new File(resultPath);
                    if (surfaceSeen && f.exists() && f.length() > 0) {
                        trace("poll: result file ready (" + f.length() + " B)");
                        deliverResult();
                        return;
                    }
                } catch (Throwable t) {
                    traceThrowable("result poll", t);
                }
                mainHandler.postDelayed(this, RESULT_POLL_MS);
            }
        };
        mainHandler.postDelayed(pollRunnable, RESULT_POLL_MS);
    }

    /**
     * 内核主循环结束（写完 NINGBEAT_RESULT）后会经 JNI 直接调用 Activity.finish()。
     * 不拦截的话进程会在结果回传前被结束，调用方只收到 CANCELED。这里先回传再真正结束。
     */
    @Override
    public void finish() {
        if (!finishing) {
            trace("finish() from native/other, delivering result first (surfaceSeen=" + surfaceSeen + ")");
            deliverResult();
            return;
        }
        super.finish();
    }

    /** 读 NINGBEAT_RESULT 回传给调用方（_diag 页 / WebView），随后结束宿主进程。 */
    private void deliverResult() {
        if (resultDelivered) return;
        resultDelivered = true;
        finishing = true;
        if (pollRunnable != null) {
            mainHandler.removeCallbacks(pollRunnable);
        }
        String result = null;
        try {
            File f = new File(resultPath);
            if (f.exists()) {
                result = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8).trim();
            }
        } catch (Exception e) {
            traceThrowable("read result", e);
        }
        Intent data = new Intent();
        if (result != null && !result.isEmpty()) {
            data.putExtra("result", result);
            mark("MARK", "result delivered bytes=" + result.length());
        } else {
            data.putExtra("error", "no result file (game aborted or failed to start)");
            mark("MARK", "result delivered empty");
        }
        try {
            setResult(RESULT_OK, data);
        } catch (Throwable t) {
            traceThrowable("setResult", t);
        }
        try {
            finish();
        } catch (Throwable t) {
            traceThrowable("finish", t);
        }
        killHostProcessLater();
    }

    private void deliverError(String msg) {
        if (resultDelivered) return;
        resultDelivered = true;
        finishing = true;
        if (pollRunnable != null) {
            mainHandler.removeCallbacks(pollRunnable);
        }
        Intent data = new Intent();
        data.putExtra("error", msg);
        try {
            setResult(RESULT_OK, data);
        } catch (Throwable t) {
            traceThrowable("setResult(error)", t);
        }
        try {
            finish();
        } catch (Throwable t) {
            traceThrowable("finish(error)", t);
        }
        killHostProcessLater();
    }

    /** 结束 :phira 进程（原生事件循环线程还在跑，进程不退会占内存）。 */
    private void killHostProcessLater() {
        mainHandler.postDelayed(() -> {
            try {
                String name = currentProcessName();
                if (name != null && name.contains(":phira")) {
                    trace("ending :phira process pid=" + Process.myPid());
                    Process.killProcess(Process.myPid());
                }
            } catch (Throwable t) {
                traceThrowable("killHostProcess", t);
            }
        }, 300);
    }

    private static String currentProcessName() {
        try {
            if (android.os.Build.VERSION.SDK_INT >= 28) {
                return Application.getProcessName();
            }
            java.io.RandomAccessFile raf = new java.io.RandomAccessFile("/proc/self/cmdline", "r");
            byte[] buf = new byte[128];
            int n = raf.read(buf);
            raf.close();
            return new String(buf, 0, Math.max(0, n), StandardCharsets.UTF_8).trim();
        } catch (Throwable t) {
            return null;
        }
    }

    /**
     * 原生 miniquad 层通过 JNI 在宿主 Activity 上回调这两个公开方法
     * （QuadNative.setFullScreen / showKeyboard）；方法缺失会让 JNI 端
     * FindMethodID 拿到空 ID 后 unwrap 中止（SIGABRT）。签名必须与原生约定一致。
     */
    public void setFullScreen(final boolean fullscreen) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                View decorView = getWindow().getDecorView();
                if (fullscreen) {
                    getWindow().setFlags(LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                            LayoutParams.FLAG_LAYOUT_NO_LIMITS);
                    if (android.os.Build.VERSION.SDK_INT >= 30) {
                        getWindow().setDecorFitsSystemWindows(false);
                    } else {
                        decorView.setSystemUiVisibility(
                                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
                    }
                } else {
                    if (android.os.Build.VERSION.SDK_INT >= 30) {
                        getWindow().setDecorFitsSystemWindows(true);
                    } else {
                        decorView.setSystemUiVisibility(0);
                    }
                }
            }
        });
    }

    public void showKeyboard(final boolean show) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                InputMethodManager imm = (InputMethodManager)
                        getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm == null || view == null) {
                    return;
                }
                if (show) {
                    imm.showSoftInput(view, 0);
                } else {
                    imm.hideSoftInputFromWindow(view.getWindowToken(), 0);
                }
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 从后台恢复：跳过暂停期间 missing 的日志增量，重置计时避免立刻误判卡死。
        activityPausedBySystem = false;
        lastLogGrowAtMs = SystemClock.uptimeMillis();
        if (!kernelFpsSeen) {
            surfaceAtMs = lastLogGrowAtMs;
        }
        try {
            File f = kernelLogFile();
            if (f.isFile()) {
                lastLogReadOffset = f.length();
            }
        } catch (Throwable t) {
            traceThrowable("logwatch resume", t);
        }
        QuadNative.activityOnResume();
        QuadNative.prprActivityOnResume();
    }

    @Override
    protected void onPause() {
        super.onPause();
        activityPausedBySystem = true;
        stopHoldVibration();
        QuadNative.activityOnPause();
        QuadNative.prprActivityOnPause();
    }

    /**
     * 返回键退出对局：回传已有结果（没有则带 error），并结束 :phira 进程。
     * 内核的事件循环线程还在运行，不结束进程的话下一局会在原进程里重复初始化而崩溃。
     */
    // ------------------------------------------------------------------
    // V29 音量键：SurfaceView + 原生窗口下系统默认放行链路不可靠（实测对局中无效，
    // 疑似按键焦点不在 SurfaceView 上），所以在 Activity 层直接调节媒体流音量。
    // 游戏音频走媒体流（STREAM_MUSIC），并弹系统音量条；长按连续调节由系统 repeat 完成。

    /** 处理音量键：是音量键则调节媒体音量并返回 true（已消费），否则返回 false。 */
    public boolean handleVolumeKey(int keyCode) {
        if (keyCode != KeyEvent.KEYCODE_VOLUME_UP
                && keyCode != KeyEvent.KEYCODE_VOLUME_DOWN
                && keyCode != KeyEvent.KEYCODE_VOLUME_MUTE) {
            return false;
        }
        try {
            android.media.AudioManager am =
                    (android.media.AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                int dir = keyCode == KeyEvent.KEYCODE_VOLUME_UP
                        ? android.media.AudioManager.ADJUST_RAISE
                        : keyCode == KeyEvent.KEYCODE_VOLUME_DOWN
                                ? android.media.AudioManager.ADJUST_LOWER
                                : android.media.AudioManager.ADJUST_TOGGLE_MUTE;
                am.adjustStreamVolume(android.media.AudioManager.STREAM_MUSIC, dir,
                        android.media.AudioManager.FLAG_SHOW_UI);
            }
        } catch (Throwable t) {
            traceThrowable("volume key", t);
        }
        return true;
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (handleVolumeKey(keyCode)) {
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP
                || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN
                || keyCode == KeyEvent.KEYCODE_VOLUME_MUTE) {
            return true; // DOWN 已处理，UP 直接吞掉，避免落到系统默认再次调节
        }
        return super.onKeyUp(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        trace("back pressed: leaving game (surfaceSeen=" + surfaceSeen + ")");
        stopHoldVibration();
        deliverResult();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (contextAttached) {
            QuadNative.releaseContext();
            contextAttached = false;
        }
        QuadNative.activityOnDestroy();
        QuadNative.prprActivityOnDestroy();
        // 未经 deliverResult/deliverError 的异常销毁（如系统回收）：同样不能让 :phira 进程带着
        // 还在运行的原生线程存活，否则下次开局必崩。
        if (!resultDelivered) {
            trace("onDestroy without result delivered, ending process");
            killHostProcessLater();
        }
    }

    /**
     * 把内核设置文件 files/data/data.json 里的 config.doubleClickToPause 改成 false。
     * 文件不存在或解析失败时什么都不做（内核会用自己的默认值）。
     */
    private void applySingleClickPause() {
        File dataFile = new File(new File(getFilesDir(), "data"), "data.json");
        if (!dataFile.isFile()) {
            trace("single-click pause: data.json not found, skip");
            return;
        }
        try {
            String raw = new String(Files.readAllBytes(dataFile.toPath()), StandardCharsets.UTF_8);
            org.json.JSONObject root = new org.json.JSONObject(raw);
            org.json.JSONObject config = root.optJSONObject("config");
            if (config == null) {
                config = new org.json.JSONObject();
                root.put("config", config);
            }
            if (!config.optBoolean("doubleClickToPause", true)) {
                return; // 已经是单击暂停
            }
            config.put("doubleClickToPause", false);
            // 保留内核原有的紧凑格式（无缩进）。
            writeFile(dataFile, root.toString());
            trace("single-click pause applied to data.json");
        } catch (Throwable t) {
            traceThrowable("single-click pause", t);
        }
    }

    /**
     * 让判定区铺满屏幕：内核默认按谱面的 16:9 画判定区，在 20:9 的手机上左右会留边。
     * 把 config.aspectRatio 设成屏幕实际比例，内核就会用整块屏幕作为视口。
     */
    /**
     * 长按触感：手指在屏幕上持续按住（长条、滑块这类需要一直按着的音符）时给轻微的持续震动，
     * 抬手即停。内核不暴露判定事件，所以这里按「按住超过 HOLD_DELAY_MS」判断；
     * 快速点按不会触发。
     */
    private static final long HOLD_DELAY_MS = 120;
    private static final int HOLD_AMPLITUDE = 45; // 0-255，约 18% 强度
    /** 长按触感总开关。V15 起默认关闭：此方案「按住即震」对应不上长滑块，等待改成跟随长条的方案后再打开。 */
    private static final boolean HOLD_VIBRATION_ENABLED = false;

    private Vibrator holdVibrator;
    private boolean holdVibrating = false;
    private final SparseLongArray holdDownTimes = new SparseLongArray();
    private final Handler holdHandler = new Handler(Looper.getMainLooper());
    private final Runnable holdStartRunnable = this::startHoldVibration;

    private void trackHoldTouch(MotionEvent event) {
        if (!HOLD_VIBRATION_ENABLED) return;
        long now = SystemClock.uptimeMillis();
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
            case MotionEvent.ACTION_POINTER_DOWN: {
                int idx = event.getActionIndex();
                holdDownTimes.put(event.getPointerId(idx), now);
                holdHandler.postDelayed(holdStartRunnable, HOLD_DELAY_MS);
                break;
            }
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_POINTER_UP:
            case MotionEvent.ACTION_CANCEL: {
                int idx = event.getActionIndex();
                holdDownTimes.delete(event.getPointerId(idx));
                if (holdDownTimes.size() == 0) stopHoldVibration();
                break;
            }
            default:
                break;
        }
    }

    private void startHoldVibration() {
        if (holdVibrating || holdDownTimes.size() == 0) return;
        long now = SystemClock.uptimeMillis();
        boolean held = false;
        for (int i = 0; i < holdDownTimes.size(); i++) {
            if (now - holdDownTimes.valueAt(i) >= HOLD_DELAY_MS) { held = true; break; }
        }
        if (!held) return;
        if (holdVibrator == null) holdVibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
        if (holdVibrator == null || !holdVibrator.hasVibrator()) return;
        int amplitude = holdVibrator.hasAmplitudeControl() ? HOLD_AMPLITUDE : VibrationEffect.DEFAULT_AMPLITUDE;
        // 持续输出（最长 60 秒，抬手时 cancel）
        VibrationEffect effect = VibrationEffect.createWaveform(
                new long[]{0, 60000}, new int[]{0, amplitude}, -1);
        try {
            // 按「媒体」用途震动：系统的「触感反馈」强度在这台机子上默认是关的，
            // 用默认用途会被系统直接忽略；媒体用途默认开启，适合游戏内震动。
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                holdVibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_MEDIA));
            } else {
                holdVibrator.vibrate(effect, new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_GAME).build());
            }
            holdVibrating = true;
            trace("hold vibration start");
        } catch (Throwable t) {
            traceThrowable("hold vibration", t);
        }
    }

    private void stopHoldVibration() {
        holdHandler.removeCallbacks(holdStartRunnable);
        holdDownTimes.clear();
        if (holdVibrating) {
            holdVibrating = false;
            if (holdVibrator != null) holdVibrator.cancel();
            trace("hold vibration stop");
        }
    }

    private void applyScreenRatio() {
        File dataFile = new File(new File(getFilesDir(), "data"), "data.json");
        if (!dataFile.isFile()) {
            trace("screen ratio: data.json not found, skip");
            return;
        }
        try {
            int w = getResources().getDisplayMetrics().widthPixels;
            int h = getResources().getDisplayMetrics().heightPixels;
            if (w <= 0 || h <= 0) return;
            double ratio = Math.round(Math.max(w, h) / (double) Math.min(w, h) * 10000.0) / 10000.0;
            String raw = new String(Files.readAllBytes(dataFile.toPath()), StandardCharsets.UTF_8);
            org.json.JSONObject root = new org.json.JSONObject(raw);
            org.json.JSONObject config = root.optJSONObject("config");
            if (config == null) {
                config = new org.json.JSONObject();
                root.put("config", config);
            }
            double current = config.isNull("aspectRatio") ? 0 : config.optDouble("aspectRatio", 0);
            if (Math.abs(current - ratio) < 0.005) {
                return; // 已是屏幕比例
            }
            config.put("aspectRatio", ratio);
            writeFile(dataFile, root.toString());
            trace("screen ratio applied: " + w + "x" + h + " -> " + ratio);
        } catch (Throwable t) {
            traceThrowable("screen ratio", t);
        }
    }

    private static void writeFile(File file, String content) {
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            Log.w(TAG, "write file failed: " + file, e);
        }
    }

    private void logTree(File dir, String indent) {
        if (dir == null || !dir.isDirectory()) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            trace(indent + child.getName() + (child.isDirectory() ? "/" : ""));
            if (child.isDirectory() && children.length < 64) {
                logTree(child, indent + "  ");
            }
        }
    }

    /** Surface + input callbacks forwarded to the native layer. */
    static class QuadSurface extends SurfaceView
            implements View.OnTouchListener, View.OnKeyListener, SurfaceHolder.Callback {

        // V33：ACTION_CANCEL 宽限。系统可能因掌缘误判/双触点合并/边缘手势把整只
        // 手势作废（发 CANCEL），而物理上手指仍按着——直接上报抬起会让内核认为
        // 「所有手指已离开」，长条 50ms 宽限（内核 UP_TOLERANCE=0.05）内没人补位
        // 就被断开。现把 CANCEL 延迟 CANCEL_GRACE_MS 再上报：期间出现 MOVE 视为
        // 手指仍在（撤销待抬），来了新按下则先补发旧指针抬起再走正常流程。
        private static final long CANCEL_GRACE_MS = 400;
        private final android.util.SparseArray<float[]> pendingCancelLifts = new android.util.SparseArray<>();
        private Runnable pendingCancelFlush = null;

        private void scheduleCancelFlush() {
            if (pendingCancelFlush != null) return;
            Runnable flush = () -> {
                pendingCancelFlush = null;
                flushPendingLifts();
            };
            pendingCancelFlush = flush;
            Context c = getContext();
            if (c instanceof PhiraActivity) {
                ((PhiraActivity) c).mainHandler.postDelayed(flush, CANCEL_GRACE_MS);
            }
        }

        private void flushPendingLifts() {
            if (pendingCancelLifts.size() == 0) return;
            long time = SystemClock.uptimeMillis();
            for (int i = 0; i < pendingCancelLifts.size(); i++) {
                int id = pendingCancelLifts.keyAt(i);
                float[] xy = pendingCancelLifts.valueAt(i);
                try {
                    QuadNative.surfaceOnTouch(id, 1, xy[0], xy[1], time);
                } catch (Throwable ignored) {
                }
            }
            pendingCancelLifts.clear();
        }

        QuadSurface(Context context) {
            super(context);
            getHolder().addCallback(this);
            setFocusable(true);
            setFocusableInTouchMode(true);
            requestFocus();
            setOnTouchListener(this);
            setOnKeyListener(this);
        }

        @Override
        public void surfaceCreated(SurfaceHolder holder) {
            Log.i("SAPP", "surfaceCreated");
            Context ctx = getContext();
            if (ctx instanceof PhiraActivity) {
                ((PhiraActivity) ctx).onSurfaceSeen();
            }
            QuadNative.surfaceOnSurfaceCreated(holder.getSurface());
        }

        @Override
        public void surfaceDestroyed(SurfaceHolder holder) {
            Log.i("SAPP", "surfaceDestroyed");
            QuadNative.surfaceOnSurfaceDestroyed(holder.getSurface());
        }

        @Override
        public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
            Log.i("SAPP", "surfaceChanged");
            QuadNative.surfaceOnSurfaceChanged(holder.getSurface(), width, height);
        }

        @Override
        public boolean onTouch(View v, MotionEvent event) {
            int pointerCount = event.getPointerCount();
            int action = event.getActionMasked();
            long time = event.getEventTime();
            float x0 = event.getX(0);
            float y0 = event.getY(0);

            try {
                Context ctx = getContext();
                if (ctx instanceof PhiraActivity) ((PhiraActivity) ctx).trackHoldTouch(event);
            } catch (Throwable ignored) {
                // 触感只是附加体验，不能影响触摸管线
            }

            try {
                QuadNative.preprocessInput(event, x0, y0, false, false);
            } catch (Throwable ignored) {
                // native side is an empty stub; keep the touch pipeline alive.
            }

            switch (action) {
                case MotionEvent.ACTION_MOVE: {
                    for (int i = 0; i < pointerCount; i++) {
                        int id = event.getPointerId(i);
                        float x = event.getX(i);
                        float y = event.getY(i);
                        // V33：被系统 CANCEL 过的手指又出现了 MOVE，说明它实际还按着
                        pendingCancelLifts.remove(id);
                        QuadNative.surfaceOnTouch(id, 0, x, y, time);
                    }
                    break;
                }
                case MotionEvent.ACTION_UP: {
                    flushPendingLifts();
                    int id = event.getPointerId(0);
                    QuadNative.surfaceOnTouch(id, 1, x0, y0, time);
                    break;
                }
                case MotionEvent.ACTION_DOWN: {
                    flushPendingLifts();
                    int id = event.getPointerId(0);
                    QuadNative.surfaceOnTouch(id, 2, x0, y0, time);
                    break;
                }
                case MotionEvent.ACTION_POINTER_UP: {
                    flushPendingLifts();
                    int pointerIndex = event.getActionIndex();
                    int id = event.getPointerId(pointerIndex);
                    float x = event.getX(pointerIndex);
                    float y = event.getY(pointerIndex);
                    QuadNative.surfaceOnTouch(id, 1, x, y, time);
                    break;
                }
                case MotionEvent.ACTION_POINTER_DOWN: {
                    flushPendingLifts();
                    int pointerIndex = event.getActionIndex();
                    int id = event.getPointerId(pointerIndex);
                    float x = event.getX(pointerIndex);
                    float y = event.getY(pointerIndex);
                    QuadNative.surfaceOnTouch(id, 2, x, y, time);
                    break;
                }
                case MotionEvent.ACTION_CANCEL: {
                    // V33：不立即上报抬起，进宽限；MOVE/新按下可撤销
                    Context c = getContext();
                    if (c instanceof PhiraActivity) {
                        ((PhiraActivity) c).trace("TOUCH cancel grace: pointers=" + pointerCount
                                + " action=" + event.getAction());
                    }
                    for (int i = 0; i < pointerCount; i++) {
                        int id = event.getPointerId(i);
                        pendingCancelLifts.put(id, new float[]{event.getX(i), event.getY(i)});
                    }
                    scheduleCancelFlush();
                    break;
                }
                default:
                    break;
            }
            return true;
        }

        @SuppressWarnings("deprecation")
        @Override
        public boolean onKey(View v, int keyCode, KeyEvent event) {
            if (keyCode == KeyEvent.KEYCODE_BACK) {
                // SurfaceView 消费所有按键，系统的默认返回处理不会触发；在这里转给 Activity。
                if (event.getAction() == KeyEvent.ACTION_UP) {
                    Context ctx = getContext();
                    if (ctx instanceof PhiraActivity) {
                        ((PhiraActivity) ctx).onBackPressed();
                    }
                }
                return true;
            }
            // 音量键：交给 Activity 层统一处理（见 handleVolumeKey）。
            if (keyCode == KeyEvent.KEYCODE_VOLUME_UP
                    || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN
                    || keyCode == KeyEvent.KEYCODE_VOLUME_MUTE) {
                return ((PhiraActivity) getContext()).handleVolumeKey(keyCode);
            }
            if (event.getAction() == KeyEvent.ACTION_DOWN && keyCode != 0) {
                QuadNative.surfaceOnKeyDown(keyCode);
            }
            if (event.getAction() == KeyEvent.ACTION_UP && keyCode != 0) {
                QuadNative.surfaceOnKeyUp(keyCode);
            }
            if (event.getAction() == KeyEvent.ACTION_UP || event.getAction() == KeyEvent.ACTION_MULTIPLE) {
                int character = event.getUnicodeChar();
                if (character == 0) {
                    String characters = event.getCharacters();
                    if (characters != null && characters.length() > 0) {
                        character = characters.charAt(0);
                    }
                }
                if (character != 0) {
                    QuadNative.surfaceOnCharacter(character);
                }
            }
            return true;
        }

        public Surface getNativeSurface() {
            return getHolder().getSurface();
        }
    }
}
