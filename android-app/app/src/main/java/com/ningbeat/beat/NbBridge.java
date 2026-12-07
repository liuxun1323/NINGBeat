package com.ningbeat.beat;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import androidx.core.content.FileProvider;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * JS bridge exposed to the WebView as {@code window.NbNative}.
 * Every public method called from JS must be annotated with {@link JavascriptInterface}.
 *
 * 注意：@JavascriptInterface 方法跑在 WebView 的 JavaBridge 线程，不是 UI 线程；
 * 所有 evaluateJavascript / startActivityForResult 都必须切回 UI 线程。
 */
public class NbBridge {

    private static final String TAG = "NbPhira";
    private static final String PREFS_NAME = "ningbeat_prefs";
    private static final String PREFS_KEY = "prefs_json";
    private static final String LIB_FILE = "library.json";
    private static final String MEDIA_BASE = "https://appassets.androidplatform.net/media";

    private static final int REQUEST_PHIRA = MainActivity.REQUEST_PHIRA;
    private static final int REQUEST_QQ_LOGIN = MainActivity.REQUEST_QQ_LOGIN;

    // 串行化后台线程池，避免并发请求打爆上游 / 本地连接。
    private final ExecutorService httpPool = Executors.newSingleThreadExecutor();

    // 内嵌对局启动防重入：旧版前端无 phiraLaunching 守卫时会连点两次，
    // 两个线程同时下载同一个 pez 缓存文件互相覆写，导致 zip 损坏 / 目录残留。
    private final java.util.concurrent.atomic.AtomicBoolean launchBusy =
            new java.util.concurrent.atomic.AtomicBoolean(false);

    private final MainActivity activity;
    private final WebView webView;

    public NbBridge(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    // ------------------------------------------------------------------
    // 日志留痕

    static void appendLog(Context context, String msg) {
        try {
            File f = new File(context.getFilesDir(), "nb-bridge.log");
            String line = System.currentTimeMillis() + " " + msg + "\n";
            FileOutputStream fos = new FileOutputStream(f, true);
            fos.write(line.getBytes(StandardCharsets.UTF_8));
            fos.close();
        } catch (Exception ignored) {
        }
    }

    void trace(String msg) {
        Log.i(TAG, msg);
        appendLog(activity, msg);
    }

    private static String safeMsg(Exception e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    // ------------------------------------------------------------------
    // 沿用：偏好 / 信息 / 外链

    @JavascriptInterface
    public String getPrefs() {
        return activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(PREFS_KEY, "{}");
    }

    @JavascriptInterface
    public void setPrefs(String json) {
        if (json == null) json = "{}";
        activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().putString(PREFS_KEY, json).apply();
    }

    @JavascriptInterface
    public String getInfo() {
        JSONObject info = new JSONObject();
        try {
            info.put("app", "ningbeat-android");
            info.put("version", "1.0");
            info.put("sdk", android.os.Build.VERSION.SDK_INT);
        } catch (Exception ignored) {
            // JSONObject never fails for these values.
        }
        return info.toString();
    }

    @JavascriptInterface
    public void openExternal(String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            activity.startActivity(intent);
        } catch (Exception ignored) {
            // No handler available; stay in the app.
        }
    }

    @JavascriptInterface
    public void log(String msg) {
        trace(msg == null ? "" : msg);
    }

    // ------------------------------------------------------------------
    // 隐藏诊断页：不接调试器也能看现场日志 / 环境 / 内核日志

    /** JS 调 {@code NbNative.openDiag()} 打开内置诊断页；异常吞掉并留痕。 */
    @JavascriptInterface
    public void openDiag() {
        try {
            DiagLog.init(activity);
            Intent intent = new Intent(activity, DiagActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
            DiagLog.mark("DIAG", "openDiag launched");
        } catch (Exception e) {
            DiagLog.mark("DIAG", "open failed: " + safeMsg(e));
        }
    }

    // ------------------------------------------------------------------
    // QQ 音乐：原生 HTTP 代理（绕开 CORS）/ 登录 / 登出

    /**
     * 原生代发 HTTP 请求。reqJson = {"url","method","headers":{...},"body":"..."}；
     * 完成后 UI 线程回调 {@code window.__nbHttp(reqId, respJson)}。
     */
    @JavascriptInterface
    public void httpFetch(String reqId, String reqJson) {
        final String id = reqId == null ? "" : reqId;
        httpPool.execute(() -> {
            String respJson;
            try {
                respJson = doHttpFetch(reqJson);
            } catch (Exception e) {
                trace("httpFetch error id=" + id + " " + safeMsg(e));
                respJson = "{\"error\":" + JSONObject.quote(safeMsg(e)) + "}";
            }
            final String body = respJson;
            callback("window.__nbHttp(" + JSONObject.quote(id) + "," + JSONObject.quote(body) + ")");
        });
    }

    private String doHttpFetch(String reqJson) throws Exception {
        JSONObject req = new JSONObject(reqJson == null ? "{}" : reqJson);
        String urlStr = req.optString("url", "");
        String method = req.optString("method", "GET").toUpperCase();
        JSONObject headers = req.optJSONObject("headers");
        String body = req.optString("body", null);

        URL url;
        try {
            url = new URL(urlStr);
        } catch (Exception e) {
            throw new IllegalStateException("invalid url: " + safeMsg(e));
        }
        String proto = url.getProtocol();
        if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) {
            throw new IllegalStateException("scheme not allowed: " + proto);
        }

        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        try {
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(15000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestMethod(method);

            // 显式 headers；Cookie 单独合并（显式给的 Cookie 优先）。
            String explicitCookie = null;
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if ("cookie".equalsIgnoreCase(k)) {
                        explicitCookie = headers.optString(k, "");
                    } else {
                        conn.setRequestProperty(k, headers.optString(k, ""));
                    }
                }
            }
            StringBuilder cookie = new StringBuilder();
            String existing = CookieManager.getInstance().getCookie(urlStr);
            if (existing != null && !existing.isEmpty()) {
                cookie.append(existing);
            }
            if (explicitCookie != null && !explicitCookie.isEmpty()) {
                if (cookie.length() > 0) cookie.append("; ");
                cookie.append(explicitCookie);
            }
            if (cookie.length() > 0) {
                conn.setRequestProperty("Cookie", cookie.toString());
            }

            if (body != null && !body.isEmpty()
                    && ("POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method))) {
                conn.setDoOutput(true);
                byte[] bodyBytes = body.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bodyBytes);
                }
            }

            long start = System.currentTimeMillis();
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            byte[] raw = readAll(in);
            String contentType = conn.getContentType();
            String text = decodeBody(raw, contentType);

            JSONObject respHeaders = new JSONObject();
            Map<String, List<String>> fields = conn.getHeaderFields();
            if (fields != null) {
                for (Map.Entry<String, List<String>> e : fields.entrySet()) {
                    if (e.getKey() == null) continue;
                    List<String> vs = e.getValue();
                    respHeaders.put(e.getKey(), vs == null || vs.isEmpty() ? "" : String.join(", ", vs));
                }
            }

            long elapsed = System.currentTimeMillis() - start;
            trace("httpFetch " + status + " " + elapsed + "ms " + truncate(urlStr));

            JSONObject resp = new JSONObject();
            resp.put("status", status);
            resp.put("headers", respHeaders);
            resp.put("text", text);
            return resp.toString();
        } finally {
            conn.disconnect();
        }
    }

    private static byte[] readAll(InputStream in) throws Exception {
        if (in == null) return new byte[0];
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
        in.close();
        return out.toByteArray();
    }

    /** 先按 Content-Type charset；缺省 UTF-8；UTF-8 出现乱码替换字符时按 GBK 兜底。 */
    private static String decodeBody(byte[] raw, String contentType) {
        String charset = null;
        if (contentType != null) {
            Matcher m = Pattern.compile("charset=([^;\\s\"']+)", Pattern.CASE_INSENSITIVE)
                    .matcher(contentType);
            if (m.find()) charset = m.group(1);
        }
        if (charset == null || charset.isEmpty()) charset = "UTF-8";
        try {
            String s = new String(raw, charset);
            if ("UTF-8".equalsIgnoreCase(charset) && s.indexOf('\uFFFD') >= 0) {
                try {
                    return new String(raw, Charset.forName("GBK"));
                } catch (Exception ignored) {
                }
            }
            return s;
        } catch (Exception e) {
            try {
                return new String(raw, StandardCharsets.UTF_8);
            } catch (Exception e2) {
                return new String(raw, Charset.forName("GBK"));
            }
        }
    }

    private static String truncate(String s) {
        if (s == null) return "";
        return s.length() <= 120 ? s : s.substring(0, 120);
    }

    /** 打开 QQ 音乐登录 WebView；结果由 MainActivity 1003 分支转回。 */
    @JavascriptInterface
    public void qqLogin() {
        activity.runOnUiThread(() -> {
            try {
                Intent intent = new Intent(activity, QqLoginActivity.class);
                activity.startActivityForResult(intent, REQUEST_QQ_LOGIN);
                trace("qqLogin launched");
            } catch (Exception e) {
                trace("qqLogin failed: " + safeMsg(e));
                callback("window.__nbQqLogin({ok:false,error:" + JSONObject.quote(safeMsg(e)) + "})");
            }
        });
    }

    /** 清除 y.qq.com / qq.com 域 Cookie + prefs.qq。 */
    @JavascriptInterface
    public void qqLogout() {
        new Thread(() -> {
            try {
                CookieManager cm = CookieManager.getInstance();
                String[] hosts = {
                        "https://y.qq.com", "https://u.y.qq.com", "https://c.y.qq.com",
                        "https://qq.com", "https://www.qq.com"
                };
                for (String host : hosts) {
                    String c = cm.getCookie(host);
                    if (c == null || c.isEmpty()) continue;
                    for (String pair : c.split(";")) {
                        String name = pair.trim().split("=", 2)[0].trim();
                        if (!name.isEmpty()) {
                            cm.setCookie(host, name + "=; Max-Age=0; Path=/; Domain=.qq.com");
                        }
                    }
                }
                cm.removeSessionCookies(null);

                SharedPreferences sp = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                String prefsJson = sp.getString(PREFS_KEY, "{}");
                try {
                    JSONObject prefs = new JSONObject(prefsJson);
                    prefs.remove("qq");
                    sp.edit().putString(PREFS_KEY, prefs.toString()).apply();
                } catch (Exception ignored) {
                }
                trace("qqLogout done");
            } catch (Exception e) {
                trace("qqLogout failed: " + safeMsg(e));
            }
        }).start();
    }

    /** 由 MainActivity.onActivityResult 的 1003 分支回调。 */
    void onQqLoginResult(int resultCode, Intent data) {
        trace("onQqLoginResult code=" + resultCode);
        if (resultCode == Activity.RESULT_OK && data != null) {
            String cookie = data.getStringExtra(QqLoginActivity.EXTRA_COOKIE);
            String uin = data.getStringExtra(QqLoginActivity.EXTRA_UIN);
            String nickname = data.getStringExtra(QqLoginActivity.EXTRA_NICKNAME);
            JSONObject out = new JSONObject();
            try {
                out.put("ok", true);
                out.put("cookie", cookie == null ? "" : cookie);
                out.put("uin", uin == null ? "" : uin);
                out.put("nickname", nickname == null ? "" : nickname);
                callback("window.__nbQqLogin(" + out.toString() + ")");
                return;
            } catch (Exception e) {
                trace("qqLogin result json error: " + safeMsg(e));
            }
        }
        callback("window.__nbQqLogin({ok:false,error:\"cancelled\"})");
    }

    // ------------------------------------------------------------------
    // 本地曲库：选择 / 导入

    @JavascriptInterface
    public void pickAudio() {
        activity.runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.setType("audio/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            try {
                activity.startActivityForResult(intent, MainActivity.REQUEST_PICK_AUDIO);
                trace("pickAudio launched");
            } catch (Exception e) {
                trace("pickAudio failed: " + safeMsg(e));
                callback("window.__nbPickedAudio({ok:false,error:"
                        + JSONObject.quote(safeMsg(e)) + "})");
            }
        });
    }

    /** 由 MainActivity.onActivityResult 回调。 */
    void onPickAudioResult(int resultCode, Intent data) {
        trace("onPickAudioResult code=" + resultCode);
        List<Uri> uris = new ArrayList<>();
        if (resultCode == Activity.RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
            ContentResolver resolver = activity.getContentResolver();
            for (Uri u : uris) {
                try {
                    resolver.takePersistableUriPermission(u,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception e) {
                    trace("takePersistable failed: " + safeMsg(e));
                }
            }
        }
        final List<Uri> picked = uris;
        new Thread(() -> {
            try {
                addTracks(picked);
                JSONObject lib = readLibrary();
                callback("window.__nbPickedAudio({ok:true,tracks:"
                        + lib.getJSONArray("tracks") + "})");
            } catch (Exception e) {
                trace("pickAudio process failed: " + safeMsg(e));
                callback("window.__nbPickedAudio({ok:false,error:"
                        + JSONObject.quote(safeMsg(e)) + "})");
            }
        }).start();
    }

    @JavascriptInterface
    public void addToLibrary(String urisJson) {
        new Thread(() -> {
            try {
                JSONArray arr = new JSONArray(urisJson == null ? "[]" : urisJson);
                List<Uri> uris = new ArrayList<>();
                for (int i = 0; i < arr.length(); i++) {
                    uris.add(Uri.parse(arr.getString(i)));
                }
                addTracks(uris);
                JSONObject lib = readLibrary();
                callback("window.__nbLibraryUpdated({ok:true,tracks:"
                        + lib.getJSONArray("tracks") + "})");
            } catch (Exception e) {
                trace("addToLibrary failed: " + safeMsg(e));
                callback("window.__nbLibraryUpdated({ok:false,error:"
                        + JSONObject.quote(safeMsg(e)) + "})");
            }
        }).start();
    }

    private void addTracks(List<Uri> uris) throws Exception {
        JSONObject lib = readLibrary();
        JSONArray tracks = lib.getJSONArray("tracks");
        Set<String> existing = new HashSet<>();
        for (int i = 0; i < tracks.length(); i++) {
            existing.add(tracks.getJSONObject(i).optString("id"));
        }
        for (Uri uri : uris) {
            if (uri == null) continue;
            String id = sha1Hex(uri.toString()).substring(0, 16);
            if (existing.contains(id)) continue;
            JSONObject track = buildTrack(uri, id);
            tracks.put(track);
            existing.add(id);
            trace("added track id=" + id + " title=" + track.optString("title"));
        }
        writeLibrary(lib);
    }

    private JSONObject buildTrack(Uri uri, String id) throws Exception {
        String title = null;
        String artist = null;
        String album = null;
        long durationMs = 0;
        boolean metaOk = false;

        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(activity, uri);
            title = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
            artist = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
            album = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM);
            String dur = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (dur != null) {
                try {
                    durationMs = Long.parseLong(dur);
                } catch (NumberFormatException ignored) {
                }
            }
            metaOk = true;
        } catch (Exception e) {
            trace("retriever failed for " + uri + ": " + safeMsg(e));
        }

        String displayName = queryDisplayName(uri);
        String name = firstNonEmpty(title, displayName);
        if (name == null || name.isEmpty()) name = "未命名";
        title = name;
        if (artist == null) artist = "";
        if (album == null) album = "";

        String coverUrl = "";
        try {
            if (metaOk) {
                byte[] pic = retriever.getEmbeddedPicture();
                if (pic != null && pic.length > 0) {
                    File dir = new File(activity.getFilesDir(), "covers");
                    if (!dir.exists()) dir.mkdirs();
                    File cover = new File(dir, id + ".jpg");
                    FileOutputStream fos = new FileOutputStream(cover);
                    fos.write(pic);
                    fos.close();
                    coverUrl = MEDIA_BASE + "/cover/" + id;
                }
            }
        } catch (Exception e) {
            trace("cover extract failed: " + safeMsg(e));
        } finally {
            try {
                retriever.release();
            } catch (Exception ignored) {
            }
        }

        JSONObject t = new JSONObject();
        t.put("key", "local:" + id);
        t.put("kind", "local");
        t.put("id", id);
        t.put("name", name);
        t.put("title", title);
        t.put("artist", artist);
        t.put("album", album);
        t.put("duration", (int) (durationMs / 1000));
        t.put("uri", uri.toString());
        t.put("path", uri.toString());
        t.put("cover", coverUrl);
        t.put("sourceLabel", "本地文件");
        t.put("lrc", "");
        return t;
    }

    private String queryDisplayName(Uri uri) {
        ContentResolver resolver = activity.getContentResolver();
        Cursor c = null;
        try {
            c = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME},
                    null, null, null);
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = c.getString(idx);
                    if (name != null) {
                        int dot = name.lastIndexOf('.');
                        return dot > 0 ? name.substring(0, dot) : name;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return null;
    }

    private static String firstNonEmpty(String... values) {
        for (String v : values) {
            if (v != null && !v.isEmpty()) return v;
        }
        return null;
    }

    // ------------------------------------------------------------------
    // 本地曲库：查询 / 删除 / 歌词 / 封面 / 清缓存

    @JavascriptInterface
    public String listLibrary() {
        JSONObject out = new JSONObject();
        try {
            JSONObject lib = readLibrary();
            out.put("ok", true);
            out.put("tracks", lib.getJSONArray("tracks"));
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", safeMsg(e));
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    @JavascriptInterface
    public String removeTrack(String key) {
        String id = resolveId(key);
        try {
            JSONObject lib = readLibrary();
            JSONArray tracks = lib.getJSONArray("tracks");
            JSONArray kept = new JSONArray();
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject t = tracks.getJSONObject(i);
                if (id.equals(t.optString("id"))) continue;
                kept.put(t);
            }
            lib.put("tracks", kept);
            writeLibrary(lib);
            deleteFile(new File(activity.getFilesDir(), "covers" + File.separator + id + ".jpg"));
            deleteFile(new File(activity.getFilesDir(), "covers" + File.separator + id + ".png"));
            deleteFile(new File(activity.getFilesDir(), "lyrics" + File.separator + id + ".lrc"));

            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("tracks", kept);
            return out.toString();
        } catch (Exception e) {
            trace("removeTrack failed: " + safeMsg(e));
            return "{\"ok\":false,\"error\":" + JSONObject.quote(safeMsg(e)) + "}";
        }
    }

    @JavascriptInterface
    public String readLyrics(String key) {
        String id = resolveId(key);
        JSONObject out = new JSONObject();
        try {
            File dir = new File(activity.getFilesDir(), "lyrics");
            File f = new File(dir, id + ".lrc");
            String data = "";
            if (f.exists()) {
                FileInputStream fis = new FileInputStream(f);
                byte[] buf = new byte[(int) f.length()];
                int off = 0;
                while (off < buf.length) {
                    int n = fis.read(buf, off, buf.length - off);
                    if (n == -1) break;
                    off += n;
                }
                fis.close();
                data = new String(buf, 0, off, StandardCharsets.UTF_8);
            }
            out.put("ok", true);
            out.put("data", data);
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("data", "");
                out.put("error", safeMsg(e));
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    @JavascriptInterface
    public String getCover(String key) {
        String id = resolveId(key);
        JSONObject out = new JSONObject();
        try {
            JSONObject lib = readLibrary();
            JSONArray tracks = lib.getJSONArray("tracks");
            String url = "";
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject t = tracks.getJSONObject(i);
                if (id.equals(t.optString("id"))) {
                    url = t.optString("cover", "");
                    break;
                }
            }
            out.put("ok", true);
            out.put("url", url);
        } catch (Exception e) {
            try {
                out.put("ok", true);
                out.put("url", "");
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    @JavascriptInterface
    public String clearCache() {
        try {
            String[] dirs = {"charts", "covers", "lyrics", "cache"};
            for (String d : dirs) {
                File dir = new File(activity.getFilesDir(), d);
                if (dir.exists()) {
                    File[] children = dir.listFiles();
                    if (children != null) {
                        for (File c : children) deleteRecursive(c);
                    }
                }
            }
            SharedPreferences sp = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String prefsJson = sp.getString(PREFS_KEY, "{}");
            try {
                JSONObject prefs = new JSONObject(prefsJson);
                prefs.put("charts", new JSONObject());
                sp.edit().putString(PREFS_KEY, prefs.toString()).apply();
            } catch (Exception ignored) {
            }
            trace("clearCache done");
            return "{\"ok\":true}";
        } catch (Exception e) {
            trace("clearCache failed: " + safeMsg(e));
            return "{\"ok\":false,\"error\":" + JSONObject.quote(safeMsg(e)) + "}";
        }
    }

    // ------------------------------------------------------------------
    // library.json 读写

    private File libraryFile() {
        return new File(activity.getFilesDir(), LIB_FILE);
    }

    private JSONObject readLibrary() {
        File f = libraryFile();
        JSONObject lib = new JSONObject();
        try {
            if (f.exists()) {
                FileInputStream fis = new FileInputStream(f);
                byte[] buf = new byte[(int) f.length()];
                int off = 0;
                while (off < buf.length) {
                    int n = fis.read(buf, off, buf.length - off);
                    if (n == -1) break;
                    off += n;
                }
                fis.close();
                lib = new JSONObject(new String(buf, 0, off, StandardCharsets.UTF_8));
            }
        } catch (Exception e) {
            trace("library parse failed: " + safeMsg(e));
            lib = new JSONObject();
        }
        try {
            if (!lib.has("tracks")) {
                lib.put("tracks", new JSONArray());
            }
        } catch (Exception ignored) {
        }
        return lib;
    }

    private void writeLibrary(JSONObject lib) throws Exception {
        FileOutputStream fos = new FileOutputStream(libraryFile());
        fos.write(lib.toString().getBytes(StandardCharsets.UTF_8));
        fos.close();
    }

    private static String resolveId(String key) {
        if (key == null) return "";
        if (key.startsWith("local:")) return key.substring("local:".length());
        return key;
    }

    // ------------------------------------------------------------------
    // 沿用：Phira 内核启动（本轮前端不会调用，保留实现）

    @JavascriptInterface
    public void launch(String pezUrl, boolean autoplay, String lyricsJson, String title) {
        if (!launchBusy.compareAndSet(false, true)) {
            trace("launch skipped: another launch is in flight");
            reportLaunchFailure(new IllegalStateException("上一次对局还在启动中，请稍候重试"));
            return;
        }
        new Thread(() -> {
            boolean dispatched = false;
            try {
                trace("launch pezUrl=" + pezUrl + " autoplay=" + autoplay);
                String absolute = resolveUrl(pezUrl);
                // 以 URL 哈希做去重目录：同一谱面重复点直接命中本地缓存，不再下载。
                String urlKey = sha256Hex(absolute.getBytes(StandardCharsets.UTF_8)).substring(0, 16);
                File chartDir = new File(activity.getFilesDir(), "charts" + File.separator + urlKey);
                // 成功标记：解压完整写 .nb-chart-ok；目录存在但无标记视为上次失败残留，整体重建。
                File okMark = new File(chartDir, ".nb-chart-ok");
                if (chartDir.isDirectory() && okMark.isFile()) {
                    trace("chart dir cached: " + chartDir.getAbsolutePath());
                } else {
                    if (chartDir.exists()) {
                        deleteRecursive(chartDir);
                        trace("stale chart dir removed: " + urlKey);
                    }
                    // 镜像源限速（~70KB/s，24MB 谱需数分钟）：流式下载 + 120s 读超时 + 失败重试。
                    File pezFile = new File(activity.getCacheDir(),
                            "pez-launch" + File.separator + urlKey + ".pez");
                    try {
                        long bytes = downloadPez(absolute, pezFile);
                        trace("downloaded bytes=" + bytes);
                        if (!chartDir.mkdirs()) {
                            throw new IllegalStateException("cannot create chart dir: " + chartDir);
                        }
                        unzipFile(pezFile, chartDir);
                        writeFile(okMark, String.valueOf(bytes));
                        pezFile.delete();
                    } catch (Exception de) {
                        // 下载/解压任一步失败都清干净残留，保证下次重试能从头来。
                        deleteRecursive(chartDir);
                        deleteFile(pezFile);
                        throw de;
                    }
                }
                trace("chartDir=" + chartDir.getAbsolutePath());

                String lyrics = lyricsJson == null ? "[]" : lyricsJson;
                writeFile(new File(chartDir, "lyrics.json"), lyrics);

                Intent intent = new Intent(activity, com.ningbeat.phira.PhiraActivity.class);
                intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_CHART_DIR, chartDir.getAbsolutePath());
                intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_AUTOPLAY, autoplay);
                intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_LYRICS, lyrics);
                intent.putExtra(com.ningbeat.phira.PhiraActivity.EXTRA_TITLE, title == null ? "" : title);

                activity.runOnUiThread(() -> activity.startActivityForResult(intent, REQUEST_PHIRA));
                dispatched = true;
                trace("startActivityForResult dispatched");
            } catch (Exception e) {
                trace("launch failed: " + e.getClass().getName() + ": " + e.getMessage());
                reportLaunchFailure(e);
            } finally {
                // 启动成功时保持占用，直到对局结束（onPhiraFinished）再放行；
                // 失败路径立即放行，允许重试。
                if (!dispatched) launchBusy.set(false);
            }
        }).start();
    }

    /** 对局结束（PhiraActivity 返回）后由 MainActivity 回调，放行下一次 launch。 */
    void onPhiraFinished() {
        launchBusy.set(false);
    }

    // ------------------------------------------------------------------
    // 打成 .pez 交给官方 Phira ImportActivity 打开（第二条路）

    private static final String BROWSER_UA =
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    /**
     * 收 PezBuild 产出的 chartJson / infoYml + 音频 / 曲绘直链，缓存目录内流式下载、
     * 打包 .pez，FileProvider 出 content://，Intent.VIEW 交给官方 Phira ImportActivity。
     * 回调 {@code window.__nbPez({reqId, ok, code, msg, pezPath, bytes})}。
     */
    @JavascriptInterface
    public void launchPhiraPez(String reqJson) {
        httpPool.execute(() -> {
            String reqId = "";
            try {
                JSONObject req = new JSONObject(reqJson == null ? "{}" : reqJson);
                reqId = req.optString("reqId", "");
                String chartJson = req.optString("chartJson", "");
                String infoYml = req.optString("infoYml", "");
                String audioUrl = req.optString("audioUrl", "");
                String coverUrl = req.optString("coverUrl", "");

                if (chartJson.isEmpty() || infoYml.isEmpty()) {
                    throw new IllegalStateException("chartJson/infoYml empty");
                }

                // 内容 hash：同一谱面重复点命中缓存，不重复下载打包。
                String digest = sha256Hex((chartJson + "|" + audioUrl + "|" + coverUrl)
                        .getBytes(StandardCharsets.UTF_8)).substring(0, 16);
                String id = "nb_" + digest;
                File dir = new File(activity.getCacheDir(), "pez" + File.separator + id);
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new IllegalStateException("cannot create pez dir: " + dir);
                }

                Map<String, String> info = parseInfoYml(infoYml);
                String chartEntry = info.containsKey("chart") ? info.get("chart") : "chart.json";
                String musicEntry = info.containsKey("music") ? info.get("music") : id + ".mp3";
                String illusEntry = info.containsKey("illustration") ? info.get("illustration") : id + ".png";

                File pezFile = new File(dir, id + ".pez");
                if (!pezFile.exists() || pezFile.length() == 0) {
                    File chartFile = new File(dir, chartEntry);
                    writeFile(chartFile, chartJson);
                    File infoFile = new File(dir, "info.yml");
                    writeFile(infoFile, infoYml);

                    File musicFile = new File(dir, musicEntry);
                    if (!audioUrl.isEmpty()) {
                        streamDownload(audioUrl, musicFile);
                    }
                    File illusFile = coverUrl.isEmpty() ? null : new File(dir, illusEntry);
                    if (illusFile != null) {
                        streamDownload(coverUrl, illusFile);
                    }

                    Map<String, File> entries = new HashMap<>();
                    entries.put("info.yml", infoFile);
                    entries.put(chartEntry, chartFile);
                    if (musicFile.exists()) entries.put(musicEntry, musicFile);
                    if (illusFile != null && illusFile.exists()) entries.put(illusEntry, illusFile);
                    zipPez(dir, id + ".pez", entries);
                }

                long bytes = pezFile.length();
                Uri uri = FileProvider.getUriForFile(
                        activity, activity.getPackageName() + ".fileprovider", pezFile);

                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/zip");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                intent.setClassName("org.flos.phira", "org.flos.phira.ImportActivity");
                intent.putExtra(Intent.EXTRA_STREAM, uri);

                final long fBytes = bytes;
                final String fReqId = reqId;
                activity.runOnUiThread(() -> {
                    try {
                        activity.startActivity(intent);
                        trace("pez launched " + pezFile.getAbsolutePath() + " bytes=" + fBytes);
                        reportPez(fReqId, true, "ok", "", pezFile.getAbsolutePath(), fBytes);
                    } catch (ActivityNotFoundException e) {
                        trace("phira not installed: " + safeMsg(e));
                        reportPez(fReqId, false, "phira_not_installed", safeMsg(e),
                                pezFile.getAbsolutePath(), fBytes);
                    } catch (Exception e) {
                        trace("pez launch failed: " + safeMsg(e));
                        reportPez(fReqId, false, "launch_failed", safeMsg(e),
                                pezFile.getAbsolutePath(), fBytes);
                    }
                });
            } catch (Exception e) {
                trace("launchPhiraPez failed: " + e.getClass().getName() + ": " + safeMsg(e));
                reportPez(reqId, false, "build_failed", safeMsg(e), "", 0);
            }
        });
    }

    private void reportPez(String reqId, boolean ok, String code, String msg,
                           String pezPath, long bytes) {
        try {
            JSONObject out = new JSONObject();
            out.put("reqId", reqId);
            out.put("ok", ok);
            out.put("code", code);
            out.put("msg", msg == null ? "" : msg);
            out.put("pezPath", pezPath == null ? "" : pezPath);
            out.put("bytes", bytes);
            callback("window.__nbPez(" + out.toString() + ")");
        } catch (Exception e) {
            callback("window.__nbPez({reqId:" + JSONObject.quote(reqId)
                    + ",ok:false,error:" + JSONObject.quote(safeMsg(e)) + "})");
        }
    }

    /** 解析 info.yml 的 key: value（去引号），条目名以它为准对齐 zip。 */
    private static Map<String, String> parseInfoYml(String yml) {
        Map<String, String> m = new HashMap<>();
        if (yml == null) return m;
        for (String line : yml.split("\n")) {
            int idx = line.indexOf(':');
            if (idx <= 0) continue;
            String k = line.substring(0, idx).trim();
            String v = line.substring(idx + 1).trim();
            v = v.replaceAll("^[\"']|[\"']$", "");
            if (!k.isEmpty()) m.put(k, v);
        }
        return m;
    }

    /** 流式下载到文件，不整体读进内存；connect 10s / read 60s，带 Referer + 浏览器 UA。 */
    private void streamDownload(String urlStr, File dest) throws Exception {
        URL url = new URL(urlStr);
        String proto = url.getProtocol();
        if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) {
            throw new IllegalStateException("scheme not allowed: " + proto);
        }
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Referer", "https://y.qq.com/");
            conn.setRequestProperty("User-Agent", BROWSER_UA);
            String existing = CookieManager.getInstance().getCookie(urlStr);
            if (existing != null && !existing.isEmpty()) {
                conn.setRequestProperty("Cookie", existing);
            }
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (in == null) {
                throw new IllegalStateException("download empty, status=" + status);
            }
            dest.getParentFile().mkdirs();
            FileOutputStream fos = new FileOutputStream(dest);
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                fos.write(buf, 0, n);
            }
            fos.close();
            trace("streamDownload " + truncate(urlStr) + " -> " + dest.getName()
                    + " bytes=" + dest.length());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** 按 info.yml 对齐的条目名打包 .pez，流式写入。 */
    private void zipPez(File dir, String pezName, Map<String, File> entries) throws Exception {
        File pez = new File(dir, pezName);
        ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(pez));
        try {
            for (Map.Entry<String, File> e : entries.entrySet()) {
                File f = e.getValue();
                if (f == null || !f.exists()) continue;
                zos.putNextEntry(new ZipEntry(e.getKey()));
                FileInputStream fis = new FileInputStream(f);
                byte[] buf = new byte[8192];
                int n;
                while ((n = fis.read(buf)) != -1) {
                    zos.write(buf, 0, n);
                }
                fis.close();
                zos.closeEntry();
            }
        } finally {
            zos.close();
        }
    }

    // ------------------------------------------------------------------

    private void callback(String js) {
        activity.runOnUiThread(() -> webView.evaluateJavascript(js, null));
    }

    private String resolveUrl(String pezUrl) {
        if (pezUrl == null) throw new IllegalArgumentException("pezUrl is null");
        if (pezUrl.startsWith("http://") || pezUrl.startsWith("https://")) {
            return pezUrl;
        }
        String base = activity.getBaseUrl();
        if (base == null || base.isEmpty()) {
            throw new IllegalStateException("no base URL to resolve relative pez URL");
        }
        try {
            return new java.net.URL(new java.net.URL(base), pezUrl).toString();
        } catch (Exception e) {
            throw new IllegalStateException("cannot resolve pez URL: " + pezUrl, e);
        }
    }

    private byte[] downloadWithCookies(String absolute) throws Exception {
        HttpURLConnectionSafe conn = new HttpURLConnectionSafe(absolute);
        try {
            conn.connect();
            byte[] body = conn.readAll();
            return body;
        } finally {
            conn.disconnect();
        }
    }

    /**
     * 曲库 pez 流式下载：写临时文件，不整包进内存。
     * 读超时 120s（镜像源 ~70KB/s，24MB 谱要几分钟，30s 会误杀慢流）；
     * 每 1MB 回调 window.__nbDownloadProgress(done,total) 给页面显示进度；
     * 失败自动重试一次。返回下载字节数。
     */
    private long downloadPez(String urlStr, File dest) throws Exception {
        Exception last = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                URL url = new URL(urlStr);
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                try {
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(120000);
                    conn.setInstanceFollowRedirects(true);
                    String cookie = CookieManager.getInstance().getCookie(urlStr);
                    if (cookie != null && !cookie.isEmpty()) {
                        conn.setRequestProperty("Cookie", cookie);
                    }
                    long total = conn.getContentLength();
                    dest.getParentFile().mkdirs();
                    long done = 0;
                    long lastMark = 0;
                    InputStream in = conn.getInputStream();
                    FileOutputStream fos = new FileOutputStream(dest);
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                        done += n;
                        if (done - lastMark >= 1048576) {
                            lastMark = done;
                            callback("window.__nbDownloadProgress(" + done + "," + total + ")");
                        }
                    }
                    fos.close();
                    in.close();
                    if (total > 0 && done < total) {
                        throw new IllegalStateException(
                                "incomplete download " + done + "/" + total);
                    }
                    callback("window.__nbDownloadProgress(" + done + "," + total + ")");
                    trace("pez download ok bytes=" + done + "/" + total);
                    return done;
                } finally {
                    conn.disconnect();
                }
            } catch (Exception e) {
                last = e;
                trace("pez download attempt " + (attempt + 1) + " failed: " + safeMsg(e));
                deleteFile(dest);
            }
        }
        throw last;
    }

    /** zip 文件解包到目录（防路径穿越）， pez → chartDir 用。 */
    private static void unzipFile(File pez, File targetDir) throws Exception {
        ZipInputStream zis = new ZipInputStream(new FileInputStream(pez));
        try {
            ZipEntry entry;
            String canonicalTarget = targetDir.getCanonicalPath();
            while ((entry = zis.getNextEntry()) != null) {
                File out = new File(targetDir, entry.getName());
                if (!out.getCanonicalPath().startsWith(canonicalTarget)) {
                    throw new IllegalStateException("zip entry escapes target dir: " + entry.getName());
                }
                if (entry.isDirectory()) {
                    out.mkdirs();
                } else {
                    out.getParentFile().mkdirs();
                    FileOutputStream fos = new FileOutputStream(out);
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = zis.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                    }
                    fos.close();
                }
                zis.closeEntry();
            }
        } finally {
            zis.close();
        }
    }

    private static String sha256Hex(byte[] data) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] hash = digest.digest(data);
        StringBuilder sb = new StringBuilder();
        for (byte b : hash) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    private static String sha1Hex(String input) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-1");
        byte[] hash = digest.digest(input.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : hash) {
            sb.append(String.format("%02x", b));
        }
        return sb.toString();
    }

    private static void unzip(byte[] pez, File targetDir) throws Exception {
        ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(pez));
        ZipEntry entry;
        String canonicalTarget = targetDir.getCanonicalPath();
        while ((entry = zis.getNextEntry()) != null) {
            File out = new File(targetDir, entry.getName());
            if (!out.getCanonicalPath().startsWith(canonicalTarget)) {
                throw new IllegalStateException("zip entry escapes target dir: " + entry.getName());
            }
            if (entry.isDirectory()) {
                out.mkdirs();
            } else {
                out.getParentFile().mkdirs();
                FileOutputStream fos = new FileOutputStream(out);
                byte[] buf = new byte[8192];
                int n;
                while ((n = zis.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                }
                fos.close();
            }
            zis.closeEntry();
        }
        zis.close();
    }

    private static void writeFile(File file, String content) throws Exception {
        FileOutputStream fos = new FileOutputStream(file);
        fos.write(content.getBytes(StandardCharsets.UTF_8));
        fos.close();
    }

    private void reportLaunchFailure(Exception e) {
        String message = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
        String escaped = JSONObject.quote(message);
        activity.runOnUiThread(() -> webView.evaluateJavascript(
                "window.__nbPhiraEnded({code: 0, result: null, error: " + escaped + "})",
                null));
    }

    private static void deleteFile(File file) {
        if (file != null && file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private static void deleteRecursive(File file) {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    /** 轻量 HttpURLConnection 包装，保留原有下载逻辑。 */
    private static final class HttpURLConnectionSafe {
        private final java.net.HttpURLConnection conn;

        HttpURLConnectionSafe(String absolute) throws Exception {
            java.net.URL url = new java.net.URL(absolute);
            conn = (java.net.HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(true);
            String cookie = CookieManager.getInstance().getCookie(absolute);
            if (cookie != null && !cookie.isEmpty()) {
                conn.setRequestProperty("Cookie", cookie);
            }
        }

        void connect() throws Exception {
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IllegalStateException("pez download failed, HTTP " + status);
            }
        }

        byte[] readAll() throws Exception {
            InputStream in = conn.getInputStream();
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            in.close();
            return out.toByteArray();
        }

        void disconnect() {
            conn.disconnect();
        }
    }
}
