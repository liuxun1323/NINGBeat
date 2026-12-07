package com.ningbeat.beat;

import android.content.Context;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Locale;

/**
 * 轻量现场诊断日志：内存环形缓冲 + 追加落盘。
 *
 * 每行格式：{@code HH:mm:ss.SSS  [线程名]  TAG  msg}。
 * 线程名单独占一列，用来判断回调是否跑在错误线程上。
 *
 * 内存缓冲固定 500 行；同时追加写 {@code filesDir/logs/diag.log}，
 * 文件超过 512 KB 滚动成 {@code diag.1.log}，App 被杀后日志仍在。
 *
 * 所有方法内部 try/catch 兜底，日志本身绝不能把 App 搞崩。
 */
public final class DiagLog {

    private static final int MAX_MEM_LINES = 500;
    private static final long MAX_FILE_BYTES = 512L * 1024L;

    private static final String LOG_DIR = "logs";
    private static final String LOG_FILE = "diag.log";
    private static final String ROLL_FILE = "diag.1.log";

    private static final DateTimeFormatter TIME_FMT =
            DateTimeFormatter.ofPattern("HH:mm:ss.SSS", Locale.US);

    private static volatile Context appCtx;
    private static final Object lock = new Object();
    private static final Deque<String> ring = new ArrayDeque<>();
    private static final Object fileLock = new Object();

    private DiagLog() {
    }

    /**
     * 初始化上下文。可在 Application.onCreate 调用，也可在首次使用前懒初始化；
     * 重复调用安全。
     */
    public static void init(Context context) {
        try {
            if (context == null) return;
            appCtx = context.getApplicationContext();
        } catch (Throwable ignored) {
        }
    }

    /** 记一行。tag / msg 为 null 会被安全替换，绝不抛出。 */
    public static void mark(String tag, String msg) {
        String line;
        try {
            String t = tag == null || tag.isEmpty() ? "?" : tag;
            String m = msg == null ? "" : msg;
            String thread = Thread.currentThread().getName();
            synchronized (lock) {
                line = LocalTime.now().format(TIME_FMT)
                        + "  [" + thread + "]  " + t + "  " + m;
                ring.addLast(line);
                while (ring.size() > MAX_MEM_LINES) {
                    ring.removeFirst();
                }
            }
            appendToFile(line);
        } catch (Throwable ignored) {
        }
    }

    /** 返回最近 n 行，按时间正序；n <= 0 时返回全部内存行。 */
    public static List<String> dumpLines(int n) {
        List<String> out = new ArrayList<>();
        try {
            int limit = n <= 0 ? MAX_MEM_LINES : n;
            synchronized (lock) {
                List<String> all = new ArrayList<>(ring);
                int from = Math.max(0, all.size() - limit);
                out.addAll(all.subList(from, all.size()));
            }
        } catch (Throwable ignored) {
        }
        return out;
    }

    /** 清空内存缓冲并删除落盘文件。 */
    public static void clear() {
        try {
            synchronized (lock) {
                ring.clear();
            }
            File dir = logDir();
            if (dir != null) {
                deleteQuiet(new File(dir, LOG_FILE));
                deleteQuiet(new File(dir, ROLL_FILE));
            }
        } catch (Throwable ignored) {
        }
    }

    // ------------------------------------------------------------------
    // 内部实现

    private static File logDir() {
        Context c = appCtx;
        if (c == null) return null;
        try {
            return new File(c.getFilesDir(), LOG_DIR);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static void appendToFile(String line) {
        File dir = logDir();
        if (dir == null) return;
        synchronized (fileLock) {
            File f = new File(dir, LOG_FILE);
            try {
                if (!dir.exists() && !dir.mkdirs()) return;
                if (f.exists() && f.length() >= MAX_FILE_BYTES) {
                    File roll = new File(dir, ROLL_FILE);
                    //noinspection ResultOfMethodCallIgnored
                    f.renameTo(roll);
                }
                try (FileOutputStream fos = new FileOutputStream(f, true)) {
                    fos.write((line + "\n").getBytes(StandardCharsets.UTF_8));
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private static void deleteQuiet(File f) {
        try {
            if (f != null && f.exists()) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        } catch (Throwable ignored) {
        }
    }
}
