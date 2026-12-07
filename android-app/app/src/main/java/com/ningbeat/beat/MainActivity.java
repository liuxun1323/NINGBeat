package com.ningbeat.beat;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;

public class MainActivity extends Activity {

    public static final int REQUEST_PHIRA = 1001;
    public static final int REQUEST_PICK_AUDIO = 1002;
    // 开源版不内置音乐平台音源：REQUEST_QQ_LOGIN(1003) 及 QQ 登录 WebView 已移除。

    private static final String TAG = "NbPhira";
    private static final String ENTRY_URL =
            "https://appassets.androidplatform.net/assets/www/index.html";

    private WebView webView;
    private NbBridge nbBridge;
    private MediaHandler mediaHandler;
    private WebViewAssetLoader assetLoader;

    // 页面 URL 在主线程 onPageFinished 中捕获；后台线程只读这个 volatile 字段，
    // 避免在非主线程调用 WebView.getUrl() 触发线程校验异常。
    private volatile String baseUrl;

    public String getBaseUrl() {
        return baseUrl;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Log.i(TAG, "MainActivity onCreate");
        createWebView();
    }

    /**
     * 创建（或重建）WebView。网页渲染进程异常退出时 onRenderProcessGone 会再次调用它，
     * 让应用回到首页而不是整个闪退。
     */
    private void createWebView() {
        if (webView != null) {
            try { webView.destroy(); } catch (Throwable ignored) { }
        }
        webView = new WebView(this);
        setContentView(webView);
        applyImmersive();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        // 让 WebView 按页面视口缩放，桌面端设计稿在手机上整体 overview，
        // 不允许用户双指放大造成布局错乱。
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        // 便于通过 Chrome DevTools 调试 WebView。
        WebView.setWebContentsDebuggingEnabled(true);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        nbBridge = new NbBridge(this, webView);
        mediaHandler = new MediaHandler(this);
        webView.addJavascriptInterface(nbBridge, "NbNative");

        assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .addPathHandler("/media/", mediaHandler)
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public android.webkit.WebResourceResponse shouldInterceptRequest(
                    WebView view, WebResourceRequest request) {
                String path = request.getUrl() == null ? "" : request.getUrl().getPath();
                if (path != null && path.startsWith("/media/")) {
                    return mediaHandler.handleUri(request.getUrl(), request.getRequestHeaders());
                }
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                baseUrl = view.getUrl();
                Log.i(TAG, "onPageFinished " + baseUrl);
                if (nbBridge != null) {
                    nbBridge.trace("onPageFinished " + baseUrl);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    String reason = "code=" + error.getErrorCode()
                            + " desc=" + error.getDescription();
                    Log.i(TAG, "main frame error: " + reason);
                    if (nbBridge != null) {
                        nbBridge.trace("onReceivedError: " + reason);
                    }
                    showLoadFailure(reason);
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                String reason = "renderer gone: crashed=" + detail.didCrash()
                        + " importance=" + detail.rendererPriorityAtExit();
                Log.e(TAG, reason);
                if (nbBridge != null) {
                    nbBridge.trace(reason);
                }
                // 必须销毁旧 WebView 并重建；返回 true 表示已处理，系统不再杀掉应用。
                createWebView();
                return true;
            }
        });

        Log.i(TAG, "loadUrl " + ENTRY_URL);
        webView.loadUrl(ENTRY_URL);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_PHIRA) {
            if (nbBridge != null) nbBridge.onPhiraResult(); // V35：释放防连点锁
            String result = data != null ? data.getStringExtra("result") : null;
            String error = data != null ? data.getStringExtra("error") : null;
            if (resultCode != RESULT_OK && error == null) {
                // 没有拿到结果也没有 error 文本：多为 :phira 内核进程崩溃后被系统以 CANCELED 回传。
                error = "内核进程异常退出（code=" + resultCode + "），请到诊断页查看日志";
            }
            String resultJson = result == null ? "null" : result;
            String errorJson = error == null ? "null" : org.json.JSONObject.quote(error);
            String js = "if (window.__nbPhiraEnded) window.__nbPhiraEnded({code: " + resultCode
                    + ", result: " + resultJson + ", error: " + errorJson + "})";
            webView.evaluateJavascript(js, null);
        } else if (requestCode == REQUEST_PICK_AUDIO) {
            Log.i(TAG, "onActivityResult REQUEST_PICK_AUDIO code=" + resultCode);
            if (nbBridge != null) {
                nbBridge.onPickAudioResult(resultCode, data);
            }
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersive();
        }
    }

    // 页面内有浮层（如结算界面）时为 true：此时返回键只关闭浮层，不退出应用。
    public volatile boolean uiOverlayShown = false;

    @Override
    public void onBackPressed() {
        if (uiOverlayShown && webView != null) {
            webView.evaluateJavascript("window.__nbOverlayBack && window.__nbOverlayBack()", null);
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private void applyImmersive() {
        WindowInsetsControllerCompat controller =
                new WindowInsetsControllerCompat(getWindow(), webView);
        controller.hide(WindowInsetsCompat.Type.systemBars());
        controller.setSystemBarsBehavior(
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }

    private void showLoadFailure(String reason) {
        String safe = reason == null ? "unknown" : reason.replace("\\", "\\\\").replace("'", "\\'");
        String js = "(function(){"
                + "var m=document.createElement('div');"
                + "m.style.cssText='position:fixed;inset:0;display:flex;align-items:center;justify-content:center;"
                + "background:#111;color:#fff;font-size:16px;padding:32px;text-align:center;z-index:99999;'"
                + "m.textContent='页面加载失败：" + safe + "';"
                + "document.body.appendChild(m);"
                + "})();";
        webView.evaluateJavascript(js, null);
    }
}
