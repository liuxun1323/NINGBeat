package com.ningbeat.phira;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.util.Log;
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
    private volatile boolean surfaceSeen = false;
    private volatile boolean resultDelivered = false;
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
        mark("SURFACE", "surfaceSeen=true");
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

    /** 读 NINGBEAT_RESULT 回传给调用方（_diag 页 / WebView），随后结束宿主进程。 */
    private void deliverResult() {
        if (resultDelivered) return;
        resultDelivered = true;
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
        QuadNative.activityOnResume();
        QuadNative.prprActivityOnResume();
    }

    @Override
    protected void onPause() {
        super.onPause();
        QuadNative.activityOnPause();
        QuadNative.prprActivityOnPause();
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
                        QuadNative.surfaceOnTouch(id, 0, x, y, time);
                    }
                    break;
                }
                case MotionEvent.ACTION_UP: {
                    int id = event.getPointerId(0);
                    QuadNative.surfaceOnTouch(id, 1, x0, y0, time);
                    break;
                }
                case MotionEvent.ACTION_DOWN: {
                    int id = event.getPointerId(0);
                    QuadNative.surfaceOnTouch(id, 2, x0, y0, time);
                    break;
                }
                case MotionEvent.ACTION_POINTER_UP: {
                    int pointerIndex = event.getActionIndex();
                    int id = event.getPointerId(pointerIndex);
                    float x = event.getX(pointerIndex);
                    float y = event.getY(pointerIndex);
                    QuadNative.surfaceOnTouch(id, 1, x, y, time);
                    break;
                }
                case MotionEvent.ACTION_POINTER_DOWN: {
                    int pointerIndex = event.getActionIndex();
                    int id = event.getPointerId(pointerIndex);
                    float x = event.getX(pointerIndex);
                    float y = event.getY(pointerIndex);
                    QuadNative.surfaceOnTouch(id, 2, x, y, time);
                    break;
                }
                case MotionEvent.ACTION_CANCEL: {
                    for (int i = 0; i < pointerCount; i++) {
                        int id = event.getPointerId(i);
                        float x = event.getX(i);
                        float y = event.getY(i);
                        QuadNative.surfaceOnTouch(id, 3, x, y, time);
                    }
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
