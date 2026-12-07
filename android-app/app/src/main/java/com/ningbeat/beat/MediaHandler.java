package com.ningbeat.beat;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;
import android.webkit.WebResourceResponse;

import androidx.annotation.NonNull;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/**
 * 把 {@code /media/audio|cover|lrc/<id>} 映射到手机本地曲库。
 * 音频必须支持 HTTP Range（206 + Content-Range），且不把整首歌读进内存。
 */
public class MediaHandler implements WebViewAssetLoader.PathHandler {

    private static final String TAG = "NbPhira";
    private static final String LIB_FILE = "library.json";

    private final Context context;

    public MediaHandler(Context context) {
        this.context = context;
    }

    @NonNull
    @Override
    public WebResourceResponse handle(@NonNull String path) {
        Uri uri = Uri.parse("https://appassets.androidplatform.net" + path);
        return handleUri(uri, new HashMap<>());
    }

    public WebResourceResponse handleUri(Uri uri, Map<String, String> headers) {
        String path = uri.getPath();
        Log.i(TAG, "media req " + uri);
        try {
            if (path == null) {
                return notFound("missing path");
            }
            String[] segs = path.split("/");
            // /media/audio/<id>  ->  ["", "media", "audio", "<id>"]
            // /media/proxy?u=...  ->  ["", "media", "proxy"]
            String type = segs.length >= 3 ? segs[2] : "";
            if ("proxy".equals(type)) {
                return serveProxy(uri, headers);
            }
            if (segs.length < 4) {
                return notFound("bad path " + path);
            }
            String id = segs[3];
            if ("chartfile".equals(type)) {
                // 已下载谱面目录里的图片：/media/chartfile/<key>/<fileName>
                return serveChartFile(id, segs.length >= 5 ? segs[4] : "");
            }
            JSONObject track = findTrack(id);
            if (track == null) {
                return notFound("id not found: " + id);
            }

            switch (type) {
                case "audio":
                    return serveAudio(Uri.parse(track.getString("uri")), headers);
                case "cover":
                    return serveCover(id);
                case "lrc":
                    return serveLrc(id);
                default:
                    return notFound("unknown type " + type);
            }
        } catch (Exception e) {
            Log.i(TAG, "media handler error: " + e.getClass().getName() + ": " + e.getMessage());
            trace("media 500: " + e.getClass().getName() + ": " + e.getMessage());
            return serverError(e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // 曲库反查

    private JSONObject findTrack(String id) {
        File f = new File(context.getFilesDir(), LIB_FILE);
        if (!f.exists()) {
            return null;
        }
        FileInputStream fis = null;
        try {
            fis = new FileInputStream(f);
            byte[] buf = new byte[(int) f.length()];
            int off = 0;
            while (off < buf.length) {
                int n = fis.read(buf, off, buf.length - off);
                if (n == -1) break;
                off += n;
            }
            JSONObject lib = new JSONObject(new String(buf, 0, off, StandardCharsets.UTF_8));
            JSONArray tracks = lib.optJSONArray("tracks");
            if (tracks == null) {
                return null;
            }
            for (int i = 0; i < tracks.length(); i++) {
                JSONObject t = tracks.getJSONObject(i);
                if (id.equals(t.optString("id"))) {
                    return t;
                }
            }
        } catch (Exception e) {
            Log.i(TAG, "library read error: " + e.getMessage());
        } finally {
            closeQuietly(fis);
        }
        return null;
    }

    // ------------------------------------------------------------------
    // 音频（Range）

    private WebResourceResponse serveAudio(Uri uri, Map<String, String> headers) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        android.os.ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r");
        if (pfd == null) {
            return notFound("cannot open descriptor: " + uri);
        }
        long total = pfd.getStatSize();
        FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());

        String mime = resolver.getType(uri);
        if (mime == null || mime.isEmpty()) {
            mime = guessAudioMime(uri);
        }

        String range = getHeader(headers, "Range");
        if (range != null && !range.isEmpty() && total >= 0) {
            long[] bounds = parseRange(range, total);
            if (bounds == null) {
                Map<String, String> h = baseHeaders();
                h.put("Content-Range", "bytes */" + total);
                return new WebResourceResponse(mime, "UTF-8", 416, "Range Not Satisfiable",
                        h, emptyStream());
            }
            long start = bounds[0];
            long end = bounds[1];
            if (start > 0) {
                long skipped = fis.skip(start);
                if (skipped < 0) {
                    skipped = 0;
                }
                // skip() 可能不一次跳完，继续补跳。
                while (skipped < start) {
                    long s = fis.skip(start - skipped);
                    if (s <= 0) break;
                    skipped += s;
                }
            }
            long len = end - start + 1;
            Map<String, String> h = baseHeaders();
            h.put("Content-Length", String.valueOf(len));
            h.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
            return new WebResourceResponse(mime, "UTF-8", 206, "Partial Content",
                    h, new BoundedInputStream(fis, len));
        }

        Map<String, String> h = baseHeaders();
        if (total >= 0) {
            h.put("Content-Length", String.valueOf(total));
        }
        return new WebResourceResponse(mime, "UTF-8", 200, "OK", h, fis);
    }

    /**
     * @return [start, end]；无法解析或越界返回 null。
     */
    private static long[] parseRange(String range, long total) {
        if (!range.startsWith("bytes=")) {
            return null;
        }
        String spec = range.substring("bytes=".length()).trim();
        int dash = spec.indexOf('-');
        if (dash < 0) {
            return null;
        }
        String a = spec.substring(0, dash).trim();
        String b = spec.substring(dash + 1).trim();
        long start;
        long end;
        try {
            if (a.isEmpty()) {
                // 后缀：-n
                long n = Long.parseLong(b);
                if (n <= 0) {
                    return null;
                }
                start = Math.max(0, total - n);
                end = total - 1;
            } else {
                start = Long.parseLong(a);
                end = b.isEmpty() ? total - 1 : Long.parseLong(b);
            }
        } catch (NumberFormatException e) {
            return null;
        }
        if (start < 0) {
            start = 0;
        }
        if (end >= total) {
            end = total - 1;
        }
        if (start > end) {
            return null;
        }
        return new long[]{start, end};
    }

    // ------------------------------------------------------------------
    // 封面 / 歌词

    private WebResourceResponse serveCover(String id) throws Exception {
        File dir = new File(context.getFilesDir(), "covers");
        File jpg = new File(dir, id + ".jpg");
        File png = new File(dir, id + ".png");
        File file;
        String mime;
        if (jpg.exists()) {
            file = jpg;
            mime = "image/jpeg";
        } else if (png.exists()) {
            file = png;
            mime = "image/png";
        } else {
            return notFound("cover missing: " + id);
        }
        Map<String, String> h = baseHeaders();
        h.put("Content-Length", String.valueOf(file.length()));
        return new WebResourceResponse(mime, "UTF-8", 200, "OK", h, new FileInputStream(file));
    }

    private WebResourceResponse serveChartFile(String key, String name) {
        if (key == null || !key.matches("[0-9a-f]{16}")
                || name == null || name.isEmpty() || name.contains("/") || name.contains("\\")
                || name.contains("..")) {
            return notFound("bad chart file");
        }
        String lower = name.toLowerCase();
        String mime = lower.endsWith(".png") ? "image/png"
                : lower.endsWith(".webp") ? "image/webp"
                : lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : null;
        if (mime == null) {
            return notFound("not an image: " + name);
        }
        File file = new File(new File(new File(context.getFilesDir(), "charts"), key), name);
        if (!file.isFile()) {
            return notFound("chart file missing: " + key + "/" + name);
        }
        Map<String, String> h = baseHeaders();
        h.put("Content-Length", String.valueOf(file.length()));
        h.put("Cache-Control", "max-age=86400");
        try {
            return new WebResourceResponse(mime, "UTF-8", 200, "OK", h, new FileInputStream(file));
        } catch (Exception e) {
            return serverError(e.getMessage());
        }
    }

    private WebResourceResponse serveLrc(String id) throws Exception {
        File dir = new File(context.getFilesDir(), "lyrics");
        File file = new File(dir, id + ".lrc");
        if (!file.exists()) {
            return notFound("lrc missing: " + id);
        }
        Map<String, String> h = baseHeaders();
        h.put("Content-Length", String.valueOf(file.length()));
        return new WebResourceResponse("text/plain; charset=utf-8", "UTF-8", 200, "OK",
                h, new FileInputStream(file));
    }

    // ------------------------------------------------------------------
    // 外网音频/资源代理 /media/proxy?u=<urlencode>&h=<base64url(json)>

    private WebResourceResponse serveProxy(Uri uri, Map<String, String> headers) {
        String target = uri.getQueryParameter("u");
        if (target == null || target.isEmpty()) {
            return proxyError(400, "missing u");
        }
        URL targetUrl;
        try {
            targetUrl = new URL(target);
        } catch (Exception e) {
            return proxyError(400, "invalid u: " + e.getMessage());
        }
        String proto = targetUrl.getProtocol();
        if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) {
            return proxyError(400, "scheme not allowed: " + proto);
        }
        String host = targetUrl.getHost();
        if (host == null || host.isEmpty() || "localhost".equalsIgnoreCase(host)) {
            return proxyError(403, "blocked host");
        }
        // SSRF 防护：拒绝回环 / 私网 / 链路本地地址。
        try {
            InetAddress addr = InetAddress.getByName(host);
            if (addr.isLoopbackAddress() || addr.isAnyLocalAddress()
                    || addr.isSiteLocalAddress() || addr.isLinkLocalAddress()) {
                return proxyError(403, "blocked private/loopback host");
            }
        } catch (Exception e) {
            return proxyError(502, "dns resolve failed: " + e.getMessage());
        }

        JSONObject customHeaders = decodeHeaderParam(uri.getQueryParameter("h"));
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) targetUrl.openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(60000);
            conn.setInstanceFollowRedirects(true);
            if (customHeaders != null) {
                Iterator<String> it = customHeaders.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    conn.setRequestProperty(k, customHeaders.optString(k, ""));
                }
            }
            String range = getHeader(headers, "Range");
            if (range != null && !range.isEmpty()) {
                conn.setRequestProperty("Range", range);
            }

            int status = conn.getResponseCode();
            InputStream upstream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String contentType = conn.getContentType();
            if (contentType == null || contentType.isEmpty()) {
                contentType = "application/octet-stream";
            }
            long total = conn.getContentLength();

            Map<String, String> h = baseHeaders();
            // 不要在响应头里重复写 Content-Type：mimeType 参数已经带了它，重复会导致
            // WebView 把头拼成 "audio/x-ogg, audio/x-ogg" 并把 Content-Length 解析成 0。

            // 包装流：网页读完（或出错）后再断开上游连接。原来在 finally 里立刻 disconnect()，
            // 会把尚未被读取的音频流直接关掉，网页端表现为 "Failed to fetch"。
            final HttpURLConnection connRef = conn;
            conn = null;
            InputStream body = new java.io.FilterInputStream(upstream) {
                @Override
                public void close() throws IOException {
                    try { super.close(); } finally { connRef.disconnect(); }
                }
            };
            // 上游忽略 Range 回了 200：本地按 Range 切片（流式，不整读进内存）。
            if (range != null && !range.isEmpty() && status == 200 && total >= 0 && upstream != null) {
                long[] bounds = parseRange(range, total);
                if (bounds != null) {
                    long start = bounds[0];
                    long end = bounds[1];
                    long len = end - start + 1;
                    if (start > 0) skipFully(body, start);
                    h.put("Content-Length", String.valueOf(len));
                    h.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
                    return new WebResourceResponse(contentType, "UTF-8", 206, "Partial Content",
                            h, new BoundedInputStream(body, len));
                }
            }
            // 不手动写 Content-Length：WebView 拦截通道下会与系统自动生成的值叠加成 "0, N"，
            // 导致媒体管线按 0 字节处理。让 WebView 按流的实际长度读取。
            String upstreamCR = connRef.getHeaderField("Content-Range");
            if (upstreamCR != null) {
                h.put("Content-Range", upstreamCR);
            }
            return new WebResourceResponse(contentType, "UTF-8", status,
                    status == 206 ? "Partial Content" : "OK", h, body);
        } catch (Exception e) {
            Log.i(TAG, "proxy error: " + e.getMessage());
            trace("proxy 502: " + e.getMessage());
            return proxyError(502, "upstream failed: " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSONObject decodeHeaderParam(String encoded) {
        if (encoded == null || encoded.isEmpty()) return null;
        try {
            String b64 = encoded.replace('-', '+').replace('_', '/');
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            Log.i(TAG, "proxy header decode failed: " + e.getMessage());
            return null;
        }
    }

    private WebResourceResponse proxyError(int code, String msg) {
        Map<String, String> h = baseHeaders();
        h.put("Content-Type", "application/json; charset=utf-8");
        String body = "{\"error\":" + JSONObject.quote(msg == null ? "proxy error" : msg) + "}";
        String reason = code == 502 ? "Bad Gateway" : (code == 403 ? "Forbidden" : "Bad Request");
        return new WebResourceResponse("application/json", "UTF-8", code, reason, h,
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    private static void skipFully(InputStream in, long n) throws IOException {
        long skipped = 0;
        while (skipped < n) {
            long s = in.skip(n - skipped);
            if (s <= 0) break;
            skipped += s;
        }
    }

    // ------------------------------------------------------------------
    // 响应构造

    private Map<String, String> baseHeaders() {
        Map<String, String> h = new HashMap<>();
        h.put("Accept-Ranges", "bytes");
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Access-Control-Allow-Headers", "*");
        h.put("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
        h.put("Cache-Control", "no-store");
        return h;
    }

    private WebResourceResponse notFound(String msg) {
        Log.i(TAG, "media 404: " + msg);
        Map<String, String> h = baseHeaders();
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", h,
                new ByteArrayInputStream(msg.getBytes(StandardCharsets.UTF_8)));
    }

    private WebResourceResponse serverError(String msg) {
        Map<String, String> h = baseHeaders();
        String body = msg == null ? "internal error" : msg;
        return new WebResourceResponse("text/plain", "UTF-8", 500, "Internal Server Error", h,
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    private static ByteArrayInputStream emptyStream() {
        return new ByteArrayInputStream(new byte[0]);
    }

    private static String guessAudioMime(Uri uri) {
        String last = uri.getLastPathSegment();
        if (last == null) {
            return "audio/mpeg";
        }
        String ext = last.toLowerCase();
        if (ext.endsWith(".ogg") || ext.endsWith(".oga")) return "audio/ogg";
        if (ext.endsWith(".wav")) return "audio/wav";
        if (ext.endsWith(".m4a") || ext.endsWith(".mp4")) return "audio/mp4";
        if (ext.endsWith(".flac")) return "audio/flac";
        return "audio/mpeg";
    }

    private static String getHeader(Map<String, String> headers, String name) {
        if (headers == null) {
            return null;
        }
        for (Map.Entry<String, String> e : headers.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) {
                return e.getValue();
            }
        }
        return null;
    }

    private void trace(String msg) {
        NbBridge.appendLog(context, msg);
    }

    private static void closeQuietly(InputStream in) {
        if (in != null) {
            try {
                in.close();
            } catch (IOException ignored) {
            }
        }
    }

    /** 限定读取长度的流，避免把整首歌读进内存。 */
    private static final class BoundedInputStream extends InputStream {
        private final InputStream in;
        private long remaining;

        BoundedInputStream(InputStream in, long limit) {
            this.in = in;
            this.remaining = limit;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) {
                return -1;
            }
            int r = in.read();
            if (r != -1) {
                remaining--;
            }
            return r;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) {
                return -1;
            }
            int toRead = (int) Math.min(len, remaining);
            int r = in.read(b, off, toRead);
            if (r > 0) {
                remaining -= r;
            }
            return r;
        }

        @Override
        public void close() throws IOException {
            in.close();
        }
    }
}
