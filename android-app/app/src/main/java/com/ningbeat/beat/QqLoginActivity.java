package com.ningbeat.beat;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.LinkedHashSet;
import java.util.Set;

/**
 * QQ 音乐登录页：独立 WebView 加载 https://y.qq.com/，用户登录完成后点「完成」，
 * 把 Cookie / uin 回传给 MainActivity（1003），由 NbBridge 回调页面。
 * 本 Activity 不直接调 JS。
 */
public class QqLoginActivity extends Activity {

    public static final String EXTRA_COOKIE = "cookie";
    public static final String EXTRA_UIN = "uin";
    public static final String EXTRA_NICKNAME = "nickname";

    private static final String TAG = "NbPhira";
    private static final String LOGIN_URL = "https://y.qq.com/";

    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#14151a"));

        // 顶部 48dp 窄栏：← 返回 ｜ 标题 ｜ 完成
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#1e2027"));
        bar.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(48)));

        Button back = new Button(this);
        back.setText("← 返回");
        back.setOnClickListener(v -> finish());

        TextView title = new TextView(this);
        title.setText("QQ 音乐登录");
        title.setTextColor(Color.WHITE);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);

        Button done = new Button(this);
        done.setText("完成");
        done.setOnClickListener(v -> onDone());

        bar.addView(back);
        bar.addView(title, titleLp);
        bar.addView(done);
        root.addView(bar);

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // UA 保持默认（移动版登录流程更简单），不改桌面 UA。
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);
        webView.setWebViewClient(new WebViewClient());
        root.addView(webView, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        Log.i(TAG, "QqLoginActivity load " + LOGIN_URL);
        webView.loadUrl(LOGIN_URL);
    }

    private void onDone() {
        CookieManager cm = CookieManager.getInstance();
        cm.flush();

        Set<String> cookieParts = new LinkedHashSet<>();
        String uin = "";
        String[] hosts = {"https://y.qq.com", "https://u.y.qq.com", "https://c.y.qq.com"};
        for (String host : hosts) {
            String c = cm.getCookie(host);
            if (c == null || c.isEmpty()) continue;
            for (String pair : c.split(";")) {
                String p = pair.trim();
                if (p.isEmpty()) continue;
                cookieParts.add(p);
                String[] kv = p.split("=", 2);
                String k = kv[0].trim();
                String val = kv.length > 1 ? kv[1].trim() : "";
                if ("uin".equals(k) || "p_uin".equals(k) || "qqmusic_uin".equals(k)) {
                    uin = normalizeUin(val);
                }
            }
        }

        String cookie = String.join("; ", cookieParts);
        Log.i(TAG, "qq login cookie parts=" + cookieParts.size() + " uin=" + uin);

        Intent data = new Intent();
        data.putExtra(EXTRA_COOKIE, cookie);
        data.putExtra(EXTRA_UIN, uin);
        data.putExtra(EXTRA_NICKNAME, "");
        setResult(RESULT_OK, data);
        finish();
    }

    private static String normalizeUin(String raw) {
        if (raw == null) return "";
        String v = raw.trim();
        if (v.startsWith("o")) v = v.substring(1);
        return v;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
