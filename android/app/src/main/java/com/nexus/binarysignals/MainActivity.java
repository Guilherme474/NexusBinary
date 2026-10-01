package com.nexus.binarysignals;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

public class MainActivity extends Activity {
    private WebView webView;
    private NexusNativeBridge nativeBridge;
    private NexusUpdateManager updateManager;
    private boolean errorVisible;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (!trustedRuntime()) return;
        getWindow().setStatusBarColor(Color.rgb(5, 7, 13));
        getWindow().setNavigationBarColor(Color.rgb(5, 7, 13));
        NexusFirebaseMessagingService.createChannel(this);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(5, 7, 13));
        // Size the WebView itself outside the system bars. WebView padding does
        // not protect the site's fixed-position login and navigation elements.
        FrameLayout container = new FrameLayout(this);
        container.setBackgroundColor(Color.rgb(5, 7, 13));
        container.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        container.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(container);
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        // Refresh obsolete page resources once when upgrading the APK. Keep
        // cookies, local storage and the installed device identity untouched.
        android.content.SharedPreferences webPrefs = getSharedPreferences("nexus_web_release", MODE_PRIVATE);
        if (webPrefs.getInt("cache_version", 0) != BuildConfig.VERSION_CODE) {
            webView.clearCache(true);
            webPrefs.edit().putInt("cache_version", BuildConfig.VERSION_CODE).apply();
        }
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);
        updateManager = new NexusUpdateManager(this);

        // Do not install NexusAndroid here: the official web-shim must create it.
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            new AlertDialog.Builder(this).setTitle("Atualize o Android System WebView")
                    .setMessage("Atualize o Android System WebView pelo Google Play e abra o NEXUS novamente.")
                    .setPositiveButton("OK", (d, w) -> finish()).setCancelable(false).show();
            return;
        }
        nativeBridge = new NexusNativeBridge(this, updateManager);
        WebViewCompat.addWebMessageListener(webView, "NexusNativeTransport",
                Collections.singleton(BuildConfig.NEXUS_WEB_URL), nativeBridge);
        try {
            WebViewCompat.addDocumentStartJavaScript(webView, readAsset("native-adapter.js"),
                    Collections.singleton(BuildConfig.NEXUS_WEB_URL));
        } catch (Exception error) {
            finish();
            return;
        }
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Embedded Firebase frames follow the same navigation as the
                // website; the native transport still requires the main frame.
                if (!request.isForMainFrame()) return false;
                if (isOfficial(request.getUrl())) return false;
                openExternal(request.getUrl());
                return true;
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !errorVisible && !isFinishing()) {
                    errorVisible = true;
                    new AlertDialog.Builder(MainActivity.this).setTitle("NEXUS indisponível")
                            .setMessage("Não foi possível carregar o NEXUS. Confira sua conexão e tente novamente.")
                            .setPositiveButton("Tentar novamente", (d, w) -> webView.loadUrl(BuildConfig.NEXUS_WEB_URL + "/"))
                            .setNegativeButton("Fechar", (d, w) -> finish())
                            .setOnDismissListener(d -> errorVisible = false).show();
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient());
        webView.loadUrl(BuildConfig.NEXUS_WEB_URL + "/");
    }

    static boolean isOfficial(Uri uri) {
        return uri != null && "https".equalsIgnoreCase(uri.getScheme())
                && "nexusbinary.up.railway.app".equalsIgnoreCase(uri.getHost())
                && (uri.getPort() == -1 || uri.getPort() == 443) && uri.getUserInfo() == null;
    }
    private boolean trustedRuntime() {
        if (NexusAppIntegrity.isSignatureValid(this) && NexusRuntimeGuard.isRuntimeTrusted(this)) return true;
        finishAndRemoveTask();
        return false;
    }
    private void openExternal(Uri uri) {
        String scheme = uri.getScheme();
        if (!("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme)
                || "mailto".equalsIgnoreCase(scheme) || "tel".equalsIgnoreCase(scheme))) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) {}
    }
    void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2201);
    }
    private String readAsset(String name) throws Exception {
        try (InputStream input = getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] bytes = new byte[4096]; int n;
            while ((n = input.read(bytes)) != -1) out.write(bytes, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }
    @Override protected void onResume() {
        super.onResume();
        if (!trustedRuntime()) return;
        if (webView != null) {
            webView.onResume();
            webView.post(() -> {
                if (isOfficial(Uri.parse(webView.getUrl() == null ? "" : webView.getUrl())))
                    webView.evaluateJavascript("window.NexusAppResume&&window.NexusAppResume();", null);
            });
        }
        if (updateManager != null) updateManager.checkNow();
    }
    @Override protected void onPause() {
        CookieManager.getInstance().flush();
        // Keep the WebView alive while Android moves NEXUS to a floating/PiP
        // window. Pausing WebView here freezes JavaScript/rendering as soon as
        // another app receives focus. The Activity lifecycle still handles
        // destruction normally, so this does not change Cloud/signal logic.
        super.onPause();
    }
    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }
    @Override protected void onDestroy() {
        if (nativeBridge != null) nativeBridge.close();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }
}

