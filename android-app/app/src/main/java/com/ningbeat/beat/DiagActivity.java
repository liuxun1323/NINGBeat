package com.ningbeat.beat;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 隐藏诊断页：不接调试器也能看现场。
 *
 * 展示：环境信息 / libphira.so 信息 / the_main 返回码 / Surface 回调时间线 /
 * 内核日志最近 200 行。支持导出纯文本到本地与下载目录、复制到剪贴板、刷新重采。
 * 所有采集与写盘均兜底，任何一步失败只在页面上标注原因，不崩页面。
 */
public class DiagActivity extends Activity {

    private static final int KERNEL_TAIL_LINES = 200;
    private static final int FILE_READ_TAIL = 400;
    private static final int REQUEST_TEST_GAME = 101;

    private TextView textView;
    private String currentText = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        DiagLog.init(this);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF101014);
        int pad = dp(10);
        root.setPadding(pad, pad, pad, pad);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);

        Button refreshBtn = makeButton("刷新");
        Button copyBtn = makeButton("复制到剪贴板");
        Button exportBtn = makeButton("导出");
        Button testGameBtn = makeButton("测试对局");
        bar.addView(refreshBtn);
        bar.addView(copyBtn);
        bar.addView(exportBtn);
        bar.addView(testGameBtn);
        root.addView(bar);

        ScrollView scroll = new ScrollView(this);
        textView = new TextView(this);
        textView.setTypeface(Typeface.MONOSPACE);
        textView.setTextColor(0xFFE8E8E8);
        textView.setTextSize(11);
        textView.setPadding(pad, pad, pad, pad);
        scroll.addView(textView);
        root.addView(scroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.MATCH_PARENT, 1f));

        setContentView(root);

        refreshBtn.setOnClickListener(v -> refresh());
        copyBtn.setOnClickListener(v -> copyToClipboard());
        exportBtn.setOnClickListener(v -> exportLog());
        testGameBtn.setOnClickListener(v -> startTestGame());

        refresh();
    }

    // ------------------------------------------------------------------
    // 测试对局：内置谱 → files/test-chart → PhiraActivity

    /** 把 assets/test-chart 镜像到 filesDir/test-chart，然后拉起内核。 */
    private void startTestGame() {
        toast("正在准备测试谱…");
        new Thread(() -> {
            String error = null;
            File chartDir = null;
            try {
                chartDir = installTestChart();
            } catch (Throwable t) {
                error = t.getClass().getSimpleName() + ": " + t.getMessage();
            }
            final String err = error;
            final File dir = chartDir;
            runOnUiThread(() -> {
                if (err != null || dir == null) {
                    toast("测试谱准备失败：" + (err == null ? "unknown" : err));
                    return;
                }
                try {
                    Intent intent = new Intent(this, com.ningbeat.phira.PhiraActivity.class);
                    intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_CHART_DIR,
                            dir.getAbsolutePath());
                    intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_AUTOPLAY, false);
                    intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_LYRICS, "[]");
                    intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_TITLE, "E2E Offline");
                    startActivityForResult(intent, REQUEST_TEST_GAME);
                } catch (Throwable t) {
                    toast("无法启动对局：" + t.getClass().getSimpleName() + ": " + t.getMessage());
                }
            });
        }).start();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_TEST_GAME) return;
        String result = data != null ? data.getStringExtra("result") : null;
        String error = data != null ? data.getStringExtra("error") : null;
        if (result != null && !result.isEmpty()) {
            toast("对局结束：" + result);
        } else if (error != null && !error.isEmpty()) {
            toast("对局未开始：" + error);
        } else {
            toast("对局未开始：无返回数据（code=" + resultCode + "）");
        }
        refresh();
    }

    /** assets/test-chart → filesDir/test-chart（先清空重建，保证谱面版本一致）。 */
    private File installTestChart() throws IOException {
        File dst = new File(getFilesDir(), "test-chart");
        if (dst.exists()) {
            deleteRecursively(dst);
        }
        if (!dst.mkdirs()) {
            throw new IOException("cannot mkdir " + dst);
        }
        copyAssetsDir("test-chart", dst);
        return dst;
    }

    private void copyAssetsDir(String assetPath, File dstDir) throws IOException {
        String[] children = getAssets().list(assetPath);
        if (children == null || children.length == 0) {
            throw new IOException("empty asset dir: " + assetPath);
        }
        for (String name : children) {
            String childAsset = assetPath + "/" + name;
            File childDst = new File(dstDir, name);
            if (getAssets().list(childAsset).length == 0) {
                try (InputStream in = getAssets().open(childAsset);
                     FileOutputStream fos = new FileOutputStream(childDst)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                    }
                }
            } else {
                if (!childDst.mkdirs()) throw new IOException("cannot mkdir " + childDst);
                copyAssetsDir(childAsset, childDst);
            }
        }
    }

    private static void deleteRecursively(File f) {
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) {
                deleteRecursively(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private Button makeButton(String label) {
        Button b = new Button(this);
        b.setText(label);
        int pad = dp(8);
        b.setPadding(pad, pad, pad, pad);
        return b;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    // ------------------------------------------------------------------
    // 采集

    private void refresh() {
        new Thread(() -> {
            final String text = collectAll();
            runOnUiThread(() -> {
                currentText = text;
                textView.setText(text);
            });
        }).start();
    }

    private String collectAll() {
        StringBuilder sb = new StringBuilder();
        try {
            sb.append("== ENV ==\n").append(collectEnv()).append("\n\n");
            sb.append("== libphira.so ==\n").append(collectNativeLib()).append("\n\n");
            sb.append("== the_main ==\n").append(collectMainRet()).append("\n\n");
            sb.append("== SURFACE timeline ==\n").append(collectSurfaceTimeline()).append("\n\n");
            sb.append("== kernel log (last ")
                    .append(KERNEL_TAIL_LINES).append(" lines) ==\n")
                    .append(collectKernelLog());
        } catch (Throwable t) {
            sb.append("\n[collect error] ").append(t.getClass().getName())
                    .append(": ").append(t.getMessage());
        }
        return sb.toString();
    }

    private String collectEnv() {
        StringBuilder sb = new StringBuilder();
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            sb.append("package: ").append(pi.packageName).append("\n");
            sb.append("versionName: ").append(pi.versionName == null ? "?" : pi.versionName)
                    .append("\n");
            long vc = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            sb.append("versionCode: ").append(vc).append("\n");
        } catch (Throwable t) {
            sb.append("package/version read error: ").append(t.getMessage()).append("\n");
        }
        sb.append("model: ").append(Build.MODEL).append("\n");
        sb.append("device: ").append(Build.DEVICE).append("\n");
        sb.append("android: ").append(Build.VERSION.RELEASE)
                .append(" (SDK ").append(Build.VERSION.SDK_INT).append(")\n");
        sb.append("ro.product.cpu.abi: ").append(getprop("ro.product.cpu.abi")).append("\n");
        sb.append("supportedAbis: ")
                .append(Build.SUPPORTED_ABIS == null ? "?" : String.join(", ", Build.SUPPORTED_ABIS))
                .append("\n");
        android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
        sb.append("screen: ").append(dm.widthPixels).append("x").append(dm.heightPixels)
                .append(" @ ").append(dm.densityDpi).append("dpi (density=")
                .append(String.format(Locale.US, "%.2f", dm.density)).append(")\n");
        return sb.toString();
    }

    private String collectNativeLib() {
        StringBuilder sb = new StringBuilder();
        try {
            String dir = getApplicationInfo().nativeLibraryDir;
            sb.append("nativeLibraryDir: ").append(dir).append("\n");
            File libDir = new File(dir);
            File so = null;
            File[] children = libDir.listFiles();
            if (children != null) {
                for (File f : children) {
                    if ("libphira.so".equals(f.getName())) {
                        so = f;
                        break;
                    }
                }
            }
            if (so == null) {
                sb.append("libphira.so: NOT FOUND in ").append(dir);
                return sb.toString();
            }
            sb.append("path: ").append(so.getAbsolutePath()).append("\n");
            sb.append("bytes: ").append(so.length()).append("\n");
            sb.append("sha256: ").append(sha256Streamed(so));
        } catch (Throwable t) {
            sb.append("native lib inspect error: ").append(t.getClass().getName())
                    .append(": ").append(t.getMessage());
        }
        return sb.toString();
    }

    /** 取最近一条 TAG=MARK 且含 the_main 的记录；没有则标「未记录」。 */
    private String collectMainRet() {
        String last = null;
        for (String line : allDiagLines()) {
            if (tagOf(line).equals("MARK") && line.contains("the_main")) {
                last = line;
            }
        }
        return last == null ? "未记录" : last;
    }

    /** 所有 TAG=SURFACE 的行，按时间正序。 */
    private String collectSurfaceTimeline() {
        List<String> out = new ArrayList<>();
        for (String line : allDiagLines()) {
            if (tagOf(line).equals("SURFACE")) {
                out.add(line);
            }
        }
        if (out.isEmpty()) return "(无 SURFACE 记录)";
        StringBuilder sb = new StringBuilder();
        for (String l : out) {
            sb.append(l).append("\n");
        }
        return sb.toString().trim();
    }

    private String collectKernelLog() {
        List<File> files = new ArrayList<>();
        File[] roots = {
                new File(getFilesDir(), "logs"),
                new File(getFilesDir(), "data/logs")
        };
        for (File root : roots) {
            if (root != null && root.isDirectory()) {
                collectLogFiles(root, files);
            }
        }
        files.sort(Comparator.comparingLong(File::lastModified));

        List<String> merged = new ArrayList<>();
        for (File f : files) {
            merged.addAll(readTailLines(f, FILE_READ_TAIL));
        }
        if (merged.isEmpty()) {
            // 兜底：读 diag.log
            merged.addAll(readTailLines(new File(new File(getFilesDir(), "logs"), "diag.log"),
                    FILE_READ_TAIL));
        }
        if (merged.isEmpty()) return "(无内核日志文件)";
        int from = Math.max(0, merged.size() - KERNEL_TAIL_LINES);
        StringBuilder sb = new StringBuilder();
        for (String l : merged.subList(from, merged.size())) {
            sb.append(l).append("\n");
        }
        return sb.toString().trim();
    }

    // ------------------------------------------------------------------
    // 导出 / 剪贴板

    private void exportLog() {
        new Thread(() -> {
            String localPath = null;
            String sharedPath = null;
            String failure = null;
            try {
                File exportsDir = new File(getFilesDir(), "exports");
                if (!exportsDir.exists()) exportsDir.mkdirs();
                String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US)
                        .format(new Date());
                File local = new File(exportsDir, "ningbeat-log-" + stamp + ".txt");
                try (FileOutputStream fos = new FileOutputStream(local)) {
                    fos.write(currentText.getBytes(StandardCharsets.UTF_8));
                }
                localPath = local.getAbsolutePath();

                if (Build.VERSION.SDK_INT >= 29) {
                    sharedPath = copyToMediaStoreDownloads(local);
                } else {
                    sharedPath = copyLegacyDownloads(local);
                }
            } catch (Throwable t) {
                failure = t.getClass().getName() + ": " + t.getMessage();
            }

            final String lp = localPath;
            final String sp = sharedPath;
            final String fail = failure;
            runOnUiThread(() -> {
                StringBuilder msg = new StringBuilder();
                if (lp != null) {
                    msg.append("本地: ").append(lp);
                } else {
                    msg.append("本地写入失败");
                }
                if (sp != null) {
                    msg.append("\n下载目录: ").append(sp);
                } else if (fail == null) {
                    msg.append("\n(下载目录写入失败，见本地路径)");
                } else {
                    msg.append("\n下载目录失败: ").append(fail);
                }
                Toast.makeText(getApplicationContext(), msg.toString(),
                        Toast.LENGTH_LONG).show();
            });
        }).start();
    }

    /** Android 10+：MediaStore.Downloads，无需存储权限。 */
    private String copyToMediaStoreDownloads(File src) throws Exception {
        ContentResolver resolver = getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, "ningbeat-log.txt");
        values.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IllegalStateException("MediaStore insert returned null");
        try (OutputStream os = resolver.openOutputStream(uri);
             FileInputStream fis = new FileInputStream(src)) {
            copyStream(fis, os);
        }
        return uri.toString();
    }

    /** Android 9 及以下：公共 Downloads 目录直写。 */
    private String copyLegacyDownloads(File src) throws Exception {
        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        if (!dir.exists()) dir.mkdirs();
        File dst = new File(dir, "ningbeat-log.txt");
        try (FileOutputStream fos = new FileOutputStream(dst);
             FileInputStream fis = new FileInputStream(src)) {
            copyStream(fis, fos);
        }
        return dst.getAbsolutePath();
    }

    private void copyToClipboard() {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                toast("剪贴板不可用");
                return;
            }
            cm.setPrimaryClip(ClipData.newPlainText("ningbeat-log", currentText));
            toast("已复制到剪贴板");
        } catch (Throwable t) {
            toast("复制失败: " + t.getMessage());
        }
    }

    private void toast(String msg) {
        Toast.makeText(getApplicationContext(), msg, Toast.LENGTH_LONG).show();
    }

    // ------------------------------------------------------------------
    // 工具

    /** 内存环形缓冲 + 落盘 diag.log / diag.1.log，按时间正序合并。 */
    private List<String> allDiagLines() {
        List<String> out = new ArrayList<>();
        File dir = new File(getFilesDir(), "logs");
        out.addAll(readTailLines(new File(dir, "diag.1.log"), Integer.MAX_VALUE));
        out.addAll(readTailLines(new File(dir, "diag.log"), Integer.MAX_VALUE));
        out.addAll(DiagLog.dumpLines(500));
        return out;
    }

    private static String tagOf(String line) {
        if (line == null) return "?";
        // 格式: HH:mm:ss.SSS  [thread]  TAG  msg
        int close = line.indexOf("]");
        if (close < 0) return "?";
        int tagStart = close + 3;
        if (tagStart >= line.length()) return "?";
        int tagEnd = line.indexOf("  ", tagStart);
        if (tagEnd < 0) tagEnd = line.length();
        return line.substring(tagStart, tagEnd).trim();
    }

    private static void collectLogFiles(File dir, List<File> out) {
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File f : children) {
            if (f.isDirectory()) {
                collectLogFiles(f, out);
            } else {
                String n = f.getName().toLowerCase(Locale.US);
                if (n.endsWith(".log") || n.endsWith(".txt")) {
                    out.add(f);
                }
            }
        }
    }

    private static List<String> readTailLines(File f, int maxLines) {
        List<String> out = new ArrayList<>();
        if (f == null || !f.exists()) return out;
        try (BufferedReader br = new BufferedReader(new InputStreamReader(
                new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                out.add(line);
                if (out.size() > maxLines) out.remove(0);
            }
        } catch (Throwable ignored) {
        }
        return out;
    }

    private static String sha256Streamed(File f) {
        try (FileInputStream fis = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[8192];
            int n;
            while ((n = fis.read(buf)) != -1) {
                md.update(buf, 0, n);
            }
            byte[] hash = md.digest();
            StringBuilder sb = new StringBuilder();
            for (byte b : hash) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (Throwable t) {
            return "(sha256 error: " + t.getMessage() + ")";
        }
    }

    private static void copyStream(FileInputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
        out.flush();
    }

    private static String getprop(String name) {
        Process p = null;
        try {
            p = Runtime.getRuntime().exec(new String[]{"getprop", name});
            byte[] buf = new byte[256];
            int n = p.getInputStream().read(buf);
            p.waitFor();
            String s = n > 0 ? new String(buf, 0, n, StandardCharsets.UTF_8).trim() : "";
            return s.isEmpty() ? "(unavailable)" : s;
        } catch (Throwable t) {
            return "(error: " + t.getMessage() + ")";
        } finally {
            if (p != null) {
                try {
                    p.destroy();
                } catch (Throwable ignored) {
                }
            }
        }
    }

}
