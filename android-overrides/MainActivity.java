package com.nexus.binarysignals;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.google.firebase.messaging.FirebaseMessaging;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

public class MainActivity extends Activity {
    private static final String CHANNEL_ID = NexusFirebaseMessagingService.CHANNEL_ID;
    private static final String WEB_URL = "https://nexusbinary.up.railway.app/";
    private static final String WEB_HOST = "nexusbinary.up.railway.app";
    private WebView webView;
    private IqOptionClient iqOptionClient;
    private CloudClient cloudClient;
    private NexusUpdateManager updateManager;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.rgb(5, 7, 13));
        getWindow().setNavigationBarColor(Color.rgb(5, 7, 13));
        createNotificationChannel();
        requestNotificationPermission();
        initializeFirebaseMessaging();

        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(5, 7, 13));
        webView.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        setContentView(webView);

        iqOptionClient = new IqOptionClient(this, webView);
        cloudClient = new CloudClient(webView);
        updateManager = new NexusUpdateManager(this);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            s.setSafeBrowsingEnabled(true);
        }

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cookies.setAcceptThirdPartyCookies(webView, true);
        }
        cookies.flush();

        webView.addJavascriptInterface(new NexusBridge(this, iqOptionClient, cloudClient), "NexusAndroid");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request == null ? null : request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(url == null ? null : Uri.parse(url));
            }
        });
        webView.setWebChromeClient(new WebChromeClient());

        // A partir da v6.7.50 o APK usa a mesma origem HTTPS do PWA.
        // Isso permite ao Firebase manter a sessão LOCAL de forma estável entre
        // fechamentos/reaberturas e evita divergência entre APK e site.
        webView.loadUrl(WEB_URL);
        webView.postDelayed(() -> { if (updateManager != null) updateManager.checkNow(); }, 1800);
    }

    private boolean handleNavigation(Uri uri) {
        if (uri == null) return true;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase();
        if ("https".equals(scheme) && WEB_HOST.equals(host)) return false;
        try {
            if ("http".equals(scheme) || "https".equals(scheme) || "mailto".equals(scheme) || "tel".equals(scheme)) {
                Intent external = new Intent(Intent.ACTION_VIEW, uri);
                startActivity(external);
            }
        } catch (Exception ignored) {}
        return true;
    }

    @Override
    protected void onResume() {
        super.onResume();
        try { if (webView != null) webView.onResume(); } catch (Exception ignored) {}
        try {
            if (cloudClient != null) {
                cloudClient.start();
                cloudClient.requestNow();
            }
        } catch (Exception ignored) {}
        try {
            if (webView != null) {
                webView.post(() -> webView.evaluateJavascript("window.NexusAppResume&&window.NexusAppResume();", null));
            }
        } catch (Exception ignored) {}
        try { if (updateManager != null) updateManager.checkNow(); } catch (Exception ignored) {}
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Sinais NEXUS",
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("CALL/PUT, horário de entrada e resultados do NEXUS");
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            manager.createNotificationChannel(channel);
        }
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2201);
        }
    }

    private void initializeFirebaseMessaging() {
        NexusFirebaseMessagingService.createChannel(this);
        FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token ->
                getSharedPreferences("nexus_fcm", MODE_PRIVATE)
                        .edit()
                        .putString("token", token)
                        .apply()
        );
    }

    public static class NexusBridge {
        private final Context context;
        private final IqOptionClient iqClient;
        private final CloudClient cloudClient;
        private volatile String firebaseIdToken = "";

        NexusBridge(Context context, IqOptionClient iqClient, CloudClient cloudClient) {
            this.context = context;
            this.iqClient = iqClient;
            this.cloudClient = cloudClient;
        }

        @JavascriptInterface
        public void connectIqOption(String identifier, String password) {
            iqClient.connect(identifier, password);
        }

        @JavascriptInterface
        public void restoreIqOptionSession() {
            iqClient.restoreSession();
        }

        @JavascriptInterface
        public boolean hasSavedIqOptionSession() {
            return iqClient.hasSavedSession();
        }

        @JavascriptInterface
        public void forgetIqOptionSession() {
            iqClient.forgetSession();
        }

        @JavascriptInterface
        public void setCloudConfig(boolean otc, boolean mg1) {
            cloudClient.setConfig(otc, mg1);
        }

        @JavascriptInterface
        public void setCloudStrategy(boolean otc, String timeframe, String recovery) {
            cloudClient.setStrategy(otc, timeframe, recovery);
        }

        @JavascriptInterface
        public void setCloudAuthToken(String token) {
            firebaseIdToken = token == null ? "" : token.trim();
            cloudClient.setFirebaseIdToken(firebaseIdToken);
        }

        @JavascriptInterface
        public void bindAccountSecure() { cloudClient.bindAccount("NexusAccountBindResult"); }

        @JavascriptInterface
        public void activateTrialSecure() { cloudClient.prepareTrial("NexusSecureTrialResult"); }

        @JavascriptInterface
        public void checkTrialSecure() { cloudClient.accessStatus("NexusSecureTrialStatus"); }

        @JavascriptInterface
        public void setCloudStrategyMode(String marketMode, String timeframe, String recovery) {
            String mode = marketMode == null ? "BOTH" : marketMode.trim().toUpperCase();
            String tf = timeframe == null ? "M1" : timeframe.trim().toUpperCase();
            String rec = recovery == null ? "NONE" : recovery.trim().toUpperCase();
            context.getSharedPreferences("nexus_fcm", Context.MODE_PRIVATE)
                    .edit()
                    .putString("selected_timeframe", tf)
                    .putString("selected_recovery", rec)
                    .putString("selected_market_mode", mode)
                    .apply();
            cloudClient.setStrategyMode(mode, tf, rec);
        }

        @JavascriptInterface
        public void startCloud() { cloudClient.start(); }

        @JavascriptInterface
        public void pauseCloud() { cloudClient.pause(); }

        @JavascriptInterface
        public void requestCloudSync() { cloudClient.requestNow(); }

        @JavascriptInterface
        public void clearCloudHistory() { cloudClient.clearHistory(); }

        @JavascriptInterface
        public void clearCloudHistoryDate(String date) { cloudClient.clearHistory(date); }

        @JavascriptInterface
        public void requestCloudHistoryPage(int offset, int limit, String timeframe, String recovery, String market, String date) {
            cloudClient.requestHistoryPage(offset, limit, timeframe, recovery, market, date);
        }

        @JavascriptInterface
        public void requestHistoryBackfill(int offset, String date, String callback) {
            cloudClient.requestHistoryBackfill(offset, date, callback);
        }

        @JavascriptInterface
        public String getAdminOverview() {
            return cloudRequest("/web-api/admin/overview", "GET", null);
        }

        @JavascriptInterface
        public String getAdminAccounts() {
            return cloudRequest("/web-api/admin/accounts", "GET", null);
        }

        @JavascriptInterface
        public String endCloudSession() {
            String result = cloudRequest("/web-api/session/end", "POST", "{}");
            firebaseIdToken = "";
            cloudClient.setFirebaseIdToken("");
            return result;
        }

        private String cloudRequest(String path, String method, String body) {
            if (firebaseIdToken == null || firebaseIdToken.isEmpty()) {
                return "{\"ok\":false,\"error\":\"firebase_token_required\"}";
            }
            HttpURLConnection connection = null;
            try {
                URL url = new URL(BuildConfig.NEXUS_CLOUD_URL + path);
                connection = (HttpURLConnection) url.openConnection();
                connection.setConnectTimeout(12000);
                connection.setReadTimeout(15000);
                connection.setRequestMethod(method);
                connection.setRequestProperty("Authorization", "Bearer " + firebaseIdToken);
                connection.setRequestProperty("Accept", "application/json");
                connection.setRequestProperty("Cache-Control", "no-store");
                connection.setRequestProperty("X-Request-Id", UUID.randomUUID().toString());
                if (body != null) {
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    connection.setDoOutput(true);
                    connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    connection.setFixedLengthStreamingMode(bytes.length);
                    try (OutputStream output = connection.getOutputStream()) {
                        output.write(bytes);
                    }
                }
                int code = connection.getResponseCode();
                InputStream stream = code >= 200 && code < 400 ? connection.getInputStream() : connection.getErrorStream();
                if (stream == null) return "{\"ok\":false,\"error\":\"http_" + code + "\"}";
                StringBuilder result = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) result.append(line);
                }
                String raw = result.toString().trim();
                return raw.isEmpty() ? "{\"ok\":false,\"error\":\"empty_response\"}" : raw;
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"network\"}";
            } finally {
                if (connection != null) connection.disconnect();
            }
        }

        @JavascriptInterface
        public void setPushEnabled(boolean enabled) {
            context.getSharedPreferences("nexus_fcm", Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean("push_enabled", enabled)
                    .apply();

            if (enabled) {
                FirebaseMessaging.getInstance().subscribeToTopic("nexus-signals");
            } else {
                FirebaseMessaging.getInstance().unsubscribeFromTopic("nexus-signals");
                NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (manager != null) manager.cancelAll();
            }
        }

        @JavascriptInterface
        public void notifySignal(String title, String body) {
            boolean enabled = context.getSharedPreferences("nexus_fcm", Context.MODE_PRIVATE)
                    .getBoolean("push_enabled", true);
            if (!enabled) return;
            if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;

            Intent intent = new Intent(context, MainActivity.class);
            intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pi = PendingIntent.getActivity(
                    context,
                    0,
                    intent,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );

            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(context, CHANNEL_ID)
                    : new Notification.Builder(context);

            builder.setSmallIcon(R.drawable.ic_stat_nexus)
                    .setColor(Color.rgb(11, 140, 255))
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setContentIntent(pi);

            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            manager.notify((int) (System.currentTimeMillis() % 100000), builder.build());
        }
    }

    @Override
    protected void onDestroy() {
        try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
        if (cloudClient != null) cloudClient.pause();
        if (iqOptionClient != null) iqOptionClient.pause();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }
}
