#!/usr/bin/env python3
from pathlib import Path
import base64
import hashlib
import os
import re
import shutil
import subprocess
import sys

root = Path(sys.argv[1] if len(sys.argv) > 1 else "NexusBinary_v6_7_46")
app = root / "app"
java_dir = app / "src/main/java/com/nexus/binarysignals"
manifest = app / "src/main/AndroidManifest.xml"
gradle = app / "build.gradle"
proguard = app / "proguard-rules.pro"
main = java_dir / "MainActivity.java"
identity = java_dir / "NexusDeviceIdentity.java"
assets_dir = app / "src/main/assets"
index_html = assets_dir / "index.html"

for p in (java_dir, manifest, gradle, proguard, main, identity, index_html):
    if not p.exists():
        raise SystemExit(f"Arquivo esperado ausente: {p}")

version_name = os.getenv("NEXUS_SECURE_VERSION_NAME", "6.7.62")
version_code = os.getenv("NEXUS_SECURE_VERSION_CODE", "6762")
try:
    numeric_version_code = int(version_code)
except ValueError:
    raise SystemExit("NEXUS_SECURE_VERSION_CODE precisa ser inteiro")
if numeric_version_code <= 6752:
    raise SystemExit("versionCode incompatível: precisa ser maior que a v6.7.52 (6752)")
cert_sha = os.getenv("NEXUS_CERT_SHA256", "").replace(":", "").strip().upper()
if not re.fullmatch(r"[A-F0-9]{64}", cert_sha):
    raise SystemExit("NEXUS_CERT_SHA256 inválido ou ausente")
cert_b64 = os.getenv("NEXUS_UPDATE_CERT_B64", "").strip()
try:
    cert_der = base64.b64decode(cert_b64, validate=True)
except ValueError:
    raise SystemExit("NEXUS_UPDATE_CERT_B64 inválido ou ausente")
if not cert_der or hashlib.sha256(cert_der).hexdigest().upper() != cert_sha:
    raise SystemExit("Certificado de atualização não corresponde ao certificado oficial")

# 2, 3 e 6: certificado oficial, build não-debug e R8/ProGuard.
g = gradle.read_text(encoding="utf-8")
g = re.sub(r'versionCode\s+\d+', f'versionCode {version_code}', g, count=1)
g = re.sub(r'versionName\s+"[^"]+"', f'versionName "{version_name}"', g, count=1)
cloud_url_line = '        buildConfigField "String", "NEXUS_CLOUD_URL", "\\"https://nexusbinary-production.up.railway.app\\""'
cert_line = f'        buildConfigField "String", "NEXUS_CERT_SHA256", "\\"{cert_sha}\\""'
update_cert_line = f'        buildConfigField "String", "NEXUS_UPDATE_CERT_B64", "\\"{cert_b64}\\""'
if "NEXUS_CERT_SHA256" not in g:
    if cloud_url_line not in g:
        raise SystemExit("NEXUS_CLOUD_URL não encontrado no Gradle")
    g = g.replace(cloud_url_line, cloud_url_line + "\n" + cert_line)
else:
    g = re.sub(r'(?m)^\s*buildConfigField\s+"String",\s*"NEXUS_CERT_SHA256".*$', cert_line, g)
if "NEXUS_UPDATE_CERT_B64" not in g:
    g = g.replace(cert_line, cert_line + "\n" + update_cert_line)
else:
    g = re.sub(r'(?m)^\s*buildConfigField\s+"String",\s*"NEXUS_UPDATE_CERT_B64".*$', update_cert_line, g)
g = g.replace("minifyEnabled false", "minifyEnabled true\n            shrinkResources true\n            debuggable false")
gradle.write_text(g, encoding="utf-8")

m = manifest.read_text(encoding="utf-8")
# O release fica explicitamente não-debugável no build.gradle. Não hardcodar
# android:debuggable no Manifest evita o erro fatal HardcodedDebugMode do Android Lint.
m = re.sub(r'\s*android:debuggable="[^"]+"', '', m)
manifest.write_text(m, encoding="utf-8")

# 1: o site oficial é a interface principal. A interface empacotada funciona
# como recuperação quando a página principal não pode ser carregada.
t = main.read_text(encoding="utf-8")
# A checagem de atualização já acontece no onResume. Remove a segunda checagem
# atrasada do onCreate para não reabrir o modal na mesma entrada do aplicativo.
t = t.replace('        webView.postDelayed(() -> { if (updateManager != null) updateManager.checkNow(); }, 1800);\n', '')
if "import android.net.Uri;" not in t:
    t = t.replace("import android.graphics.Color;", "import android.graphics.Color;\nimport android.net.Uri;")
if "import android.webkit.WebResourceRequest;" not in t:
    t = t.replace("import android.webkit.JavascriptInterface;", "import android.webkit.JavascriptInterface;\nimport android.webkit.WebResourceRequest;")

native_bridge = '        webView.addJavascriptInterface(new NexusBridge(this, iqOptionClient, cloudClient), "NexusAndroid");'
if native_bridge not in t:
    raise SystemExit("NexusBridge original não encontrada")
t = t.replace(native_bridge,
    '        nativeBridge = new NexusBridge(this, iqOptionClient, cloudClient);\n'
    '        webView.addJavascriptInterface(new WebBridge(nativeBridge), "NexusNative");', 1)
if '    private WebView webView;' not in t:
    raise SystemExit("Campo WebView original não encontrado")
t = t.replace('    private WebView webView;',
    '    private WebView webView;\n    private NexusBridge nativeBridge;\n    private boolean localFallbackLoaded;', 1)
local_load = '        webView.loadUrl("file:///android_asset/index.html");'
if local_load not in t:
    raise SystemExit("Página inicial empacotada não encontrada")
t = t.replace(local_load, '        webView.loadUrl("https://nexusbinary.up.railway.app/");', 1)

admin_imports = [
    "import java.io.BufferedReader;",
    "import java.io.InputStream;",
    "import java.io.InputStreamReader;",
    "import java.io.OutputStream;",
    "import java.net.HttpURLConnection;",
    "import java.net.URL;",
    "import java.nio.charset.StandardCharsets;",
    "import java.util.UUID;",
]
if any(x not in t for x in admin_imports):
    anchor = "import com.google.firebase.messaging.FirebaseMessaging;"
    if anchor not in t:
        raise SystemExit("Âncora de imports Firebase ausente")
    missing = "\n".join(x for x in admin_imports if x not in t)
    t = t.replace(anchor, anchor + "\n\n" + missing, 1)

if "NexusAppIntegrity.isSignatureValid" not in t:
    t = t.replace(
        "super.onCreate(savedInstanceState);",
        "super.onCreate(savedInstanceState);\n"
        "        if (!NexusAppIntegrity.isSignatureValid(this) || !NexusRuntimeGuard.isRuntimeTrusted(this)) {\n"
        "            finishAndRemoveTask();\n"
        "            return;\n"
        "        }",
        1,
    )

if "WebView.setWebContentsDebuggingEnabled(false);" not in t:
    t = t.replace(
        "WebSettings s = webView.getSettings();",
        "WebView.setWebContentsDebuggingEnabled(false);\n        WebSettings s = webView.getSettings();",
        1,
    )

client_pattern = re.compile(
    r'        webView\.setWebViewClient\(new WebViewClient\(\) \{.*?'
    r'        \}\);\n'
    r'        webView\.setWebChromeClient',
    re.S,
)
client_new = '''        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleWebNavigation(request == null || request.getUrl() == null ? "" : request.getUrl().toString());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleWebNavigation(url);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame())
                    showLocalFallback(view, request.getUrl().toString());
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int code, String description, String failedUrl) {
                super.onReceivedError(view, code, description, failedUrl);
                showLocalFallback(view, failedUrl);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, android.webkit.WebResourceResponse response) {
                super.onReceivedHttpError(view, request, response);
                if (request != null && request.isForMainFrame() && response != null && response.getStatusCode() >= 500)
                    showLocalFallback(view, request.getUrl().toString());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (!isTrustedWebUrl(url)) {
                    try { view.removeJavascriptInterface("NexusAndroid"); } catch (Exception ignored) {}
                    try { view.removeJavascriptInterface("NexusNative"); } catch (Exception ignored) {}
                }
                // NEXUS Cloud só inicia depois que a camada de acesso libera o app.
            }
        });
        webView.setWebChromeClient'''
if "shouldOverrideUrlLoading(WebView view, WebResourceRequest request)" not in t:
    t, count = client_pattern.subn(client_new, t, count=1)
    if count != 1:
        raise SystemExit("Bloco WebViewClient esperado não encontrado")

helper_anchor = '''    private void createNotificationChannel() {'''
helpers = '''    private boolean handleWebNavigation(String url) {
        if (isTrustedWebUrl(url)) return false;
        try {
            Uri uri = Uri.parse(url == null ? "" : url);
            String scheme = uri.getScheme();
            if ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme)) {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            }
        } catch (Exception ignored) {
        }
        return true;
    }

    private void showLocalFallback(WebView view, String failedUrl) {
        if (localFallbackLoaded || !isOfficialWebRoot(failedUrl)) return;
        localFallbackLoaded = true;
        getSharedPreferences("nexus_fcm", MODE_PRIVATE).edit()
                .putString("selected_engine_source", "CURRENT").apply();
        view.addJavascriptInterface(nativeBridge, "NexusAndroid");
        view.loadUrl("file:///android_asset/index.html");
    }

    private static boolean isOfficialWebRoot(String url) {
        if (!isTrustedWebUrl(url)) return false;
        Uri uri = Uri.parse(url);
        String path = uri.getPath();
        return path == null || path.isEmpty() || "/".equals(path);
    }

    private static boolean isTrustedWebUrl(String url) {
        try {
            String value = url == null ? "" : url.trim();
            if (value.startsWith("file:///android_asset/")) return true;
            Uri uri = Uri.parse(value);
            return "https".equalsIgnoreCase(uri.getScheme())
                    && "nexusbinary.up.railway.app".equalsIgnoreCase(uri.getHost());
        } catch (Exception ignored) {
            return false;
        }
    }

'''
if "private static boolean isTrustedWebUrl" not in t:
    if helper_anchor not in t:
        raise SystemExit("Âncora de helpers da MainActivity ausente")
    t = t.replace(helper_anchor, helpers + helper_anchor, 1)

resume_old = '''    protected void onResume() {
        super.onResume();
'''
resume_new = '''    protected void onResume() {
        super.onResume();
        if (!NexusAppIntegrity.isSignatureValid(this) || !NexusRuntimeGuard.isRuntimeTrusted(this)) {
            finishAndRemoveTask();
            return;
        }
'''
if "finishAndRemoveTask();" not in t[t.find("protected void onResume()"):t.find("protected void onResume()")+350]:
    if resume_old not in t:
        raise SystemExit("onResume não encontrado")
    t = t.replace(resume_old, resume_new, 1)

# NEXUS v6.7.62: APK deve expor somente Mercado/OTC e retomar o estado do Cloud
# sem reintroduzir o perfil legado BOTH. A interface Web já usa este contrato.
asset_app = assets_dir / "app.js"
if asset_app.exists():
    a = asset_app.read_text(encoding="utf-8")
    a = a.replace("localStorage.getItem('nexusMarketMode')||'BOTH'", "localStorage.getItem('nexusMarketMode')||'REGULAR'")
    a = a.replace("localStorage.getItem('nexusMarketMode')||marketMode||'BOTH'", "localStorage.getItem('nexusMarketMode')||marketMode||'REGULAR'")
    a = a.replace("mode||'BOTH'", "mode||'REGULAR'")
    # Migração defensiva: instalações antigas que salvaram BOTH passam para Mercado.
    migration = "if(String(localStorage.getItem('nexusMarketMode')||'').toUpperCase()==='BOTH'){localStorage.setItem('nexusMarketMode','REGULAR');}"
    if migration not in a:
        a = migration + "\n" + a
    # O APK não deve exibir a opção legada Ambos em nenhum seletor de mercado.
    a = re.sub(r'(?is)<option[^>]*value=[\\\"\\\']BOTH[\\\"\\\'][^>]*>.*?</option>', '', a)
    a = re.sub(r'(?is)<button[^>]*data-market-mode=[\\\"\\\']BOTH[\\\"\\\'][^>]*>.*?</button>', '', a)
    asset_app.write_text(a, encoding="utf-8")

# Ao voltar do background, força sincronização imediata. O Cloud continua sendo
# a fonte de verdade; isso evita aguardar o próximo ciclo normal do scheduler.
resume_sync = '''        try {
            if (webView != null) webView.evaluateJavascript("if(window.NexusAppResume){window.NexusAppResume();}else if(window.NexusAndroid&&NexusAndroid.requestCloudSync){NexusAndroid.requestCloudSync();}", null);
        } catch (Exception ignored) {}
'''
resume_pos = t.find("protected void onResume()")
if resume_pos >= 0:
    body_pos = t.find("        if (!NexusAppIntegrity.isSignatureValid", resume_pos)
    if body_pos >= 0 and "window.NexusAppResume" not in t[resume_pos:resume_pos+1200]:
        # Executa depois das validações de integridade inseridas acima.
        insert_pos = t.find("        }\n", body_pos) + len("        }\n")
        t = t[:insert_pos] + resume_sync + t[insert_pos:]

# Restaura a ponte administrativa da v6.7.52 sem ampliar acesso:
# o endpoint continua validando Firebase + ADMIN no servidor.
if "private volatile String firebaseIdToken" not in t:
    field_anchor = "        private final CloudClient cloudClient;\n"
    if field_anchor not in t:
        raise SystemExit("Campo CloudClient da NexusBridge não encontrado")
    t = t.replace(field_anchor, field_anchor + '        private volatile String firebaseIdToken = "";\n', 1)

token_anchor = '            String token = firebaseIdToken == null ? "" : firebaseIdToken.trim();\n'
if token_anchor in t and "this.firebaseIdToken = token;" not in t:
    t = t.replace(token_anchor, token_anchor + "            this.firebaseIdToken = token;\n", 1)

admin_bridge_anchor = '''        @JavascriptInterface
        public void setPushEnabled(boolean enabled) {'''
admin_bridge_methods = '''        @JavascriptInterface
        public String getAdminOverview() {
            return cloudRequest("/web-api/admin/overview", "GET", null);
        }

        @JavascriptInterface
        public String getAdminAccounts() {
            return cloudRequest("/web-api/admin/accounts", "GET", null);
        }

        private String cloudRequest(String path, String method, String body) {
            if (firebaseIdToken == null || firebaseIdToken.isEmpty()) {
                return "{\\\"ok\\\":false,\\\"error\\\":\\\"firebase_token_required\\\"}";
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
                InputStream input = code >= 200 && code < 400 ? connection.getInputStream() : connection.getErrorStream();
                StringBuilder out = new StringBuilder();
                if (input != null) {
                    try (BufferedReader reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = reader.readLine()) != null) out.append(line);
                    }
                }
                String result = out.toString().trim();
                return result.isEmpty()
                        ? "{\\\"ok\\\":" + (code >= 200 && code < 300 ? "true" : "false") + ",\\\"http\\\":" + code + "}"
                        : result;
            } catch (Exception e) {
                return "{\\\"ok\\\":false,\\\"error\\\":\\\"network\\\"}";
            } finally {
                if (connection != null) connection.disconnect();
            }
        }

'''
if "public String getAdminAccounts()" not in t:
    if admin_bridge_anchor not in t:
        raise SystemExit("Âncora setPushEnabled da NexusBridge ausente")
    t = t.replace(admin_bridge_anchor, admin_bridge_methods + admin_bridge_anchor, 1)

web_bridge_methods = '''        @JavascriptInterface
        public void setWebSession(boolean authenticated) {
            context.getSharedPreferences("nexus_fcm", Context.MODE_PRIVATE)
                    .edit().putBoolean("authenticated", authenticated).apply();
            boolean enabled = context.getSharedPreferences("nexus_fcm", Context.MODE_PRIVATE)
                    .getBoolean("push_enabled", true);
            if (authenticated && enabled) {
                FirebaseMessaging.getInstance().subscribeToTopic("nexus-signals");
            } else {
                FirebaseMessaging.getInstance().unsubscribeFromTopic("nexus-signals");
                NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (manager != null) manager.cancelAll();
            }
        }

        @JavascriptInterface
        public void setWebStrategyMode(String source, String marketMode, String timeframe, String recovery) {
            String selectedSource = "QUOTEX".equalsIgnoreCase(source) ? "QUOTEX" : "CURRENT";
            String selectedMarket = selectedSource.equals("QUOTEX") ? "OTC" : marketMode;
            context.getSharedPreferences("nexus_fcm", Context.MODE_PRIVATE).edit()
                    .putString("selected_engine_source", selectedSource)
                    .putString("selected_market_mode", selectedMarket)
                    .putString("selected_timeframe", timeframe)
                    .putString("selected_recovery", recovery).apply();
        }

'''
if "public void setWebSession(boolean authenticated)" not in t:
    if admin_bridge_anchor not in t:
        raise SystemExit("Âncora setPushEnabled da ponte web ausente")
    t = t.replace(admin_bridge_anchor, web_bridge_methods + admin_bridge_anchor, 1)

web_bridge_class = '''    public static class WebBridge {
        private final NexusBridge nativeBridge;

        WebBridge(NexusBridge nativeBridge) { this.nativeBridge = nativeBridge; }

        @JavascriptInterface
        public void setWebSession(boolean authenticated) { nativeBridge.setWebSession(authenticated); }

        @JavascriptInterface
        public void setWebStrategyMode(String source, String marketMode, String timeframe, String recovery) {
            nativeBridge.setWebStrategyMode(source, marketMode, timeframe, recovery);
        }

        @JavascriptInterface
        public void setPushEnabled(boolean enabled) { nativeBridge.setPushEnabled(enabled); }

        @JavascriptInterface
        public void notifySignal(String title, String body) { nativeBridge.notifySignal(title, body); }
    }

'''
if "public static class WebBridge" not in t:
    class_anchor = '    public static class NexusBridge {'
    if class_anchor not in t:
        raise SystemExit("Classe NexusBridge original não encontrada")
    t = t.replace(class_anchor, web_bridge_class + class_anchor, 1)

main.write_text(t, encoding="utf-8")

# O tópico antigo não pode mostrar um sinal do motor Atual quando a WebView
# apresenta a Quotex. Mensagens sem fonte pertencem ao motor Atual.
fcm_service = java_dir / "NexusFirebaseMessagingService.java"
fcm = fcm_service.read_text(encoding="utf-8")
source_anchor = '        String msgTf = data.get("timeframe");'
if source_anchor not in fcm:
    raise SystemExit("Filtro FCM original não encontrado")
fcm = fcm.replace(source_anchor,
    '        String selectedSource = getSharedPreferences("nexus_fcm", MODE_PRIVATE)\n'
    '                .getString("selected_engine_source", "CURRENT");\n'
    '        String signalSource = data.get("engineSource");\n'
    '        if (signalSource == null) signalSource = "CURRENT";\n'
    '        if (!signalSource.equalsIgnoreCase(selectedSource)) return;\n\n'
    + source_anchor, 1)
fcm_service.write_text(fcm, encoding="utf-8")

# Impede iframes/objects de terceiros de herdarem acesso ao JavascriptInterface.
h = index_html.read_text(encoding="utf-8")
csp = '<meta http-equiv="Content-Security-Policy" content="frame-src \'none\'; object-src \'none\'; base-uri \'none\';">'
if csp not in h:
    if "<head>" in h:
        h = h.replace("<head>", "<head>\n  " + csp, 1)
    else:
        raise SystemExit("<head> não encontrado")
admin_ui_source = Path("apk-security/admin-accounts.js")
if not admin_ui_source.exists():
    raise SystemExit("Módulo admin-accounts.js ausente")
shutil.copy2(admin_ui_source, assets_dir / "admin-accounts.js")
admin_script = f'<script src="admin-accounts.js?v={version_code}"></script>'
if admin_script not in h:
    if "</body>" not in h:
        raise SystemExit("</body> não encontrado para módulo administrativo")
    h = h.replace("</body>", admin_script + "\n</body>", 1)
index_html.write_text(h, encoding="utf-8")

# Remove completamente a opção MHI da interface Android empacotada.
# O backend não expõe mais MHI; o APK também não deve oferecer/selecionar esse modo.
h = index_html.read_text(encoding="utf-8")
h = re.sub(
    r"""<(?P<tag>button|div|label|a)\b(?=[^>]*\bdata-market-mode=['"]MHI['"])[^>]*>.*?</(?P=tag)>""",
    '',
    h,
    flags=re.IGNORECASE | re.DOTALL,
)
# Fallback visual para marcações legadas que tenham sobrevivido a variações do HTML.
mhi_css = '<style>[data-market-mode="MHI"],[data-market-mode="mhi"]{display:none!important}</style>'
if mhi_css not in h:
    h = h.replace('</head>', mhi_css + '\n</head>', 1)
index_html.write_text(h, encoding="utf-8")

app_js = assets_dir / "app.js"
if app_js.exists():
    js = app_js.read_text(encoding="utf-8")
    # Configurações antigas salvas como MHI passam para OTC, sem reativar um terceiro modo.
    js = re.sub(r"""(?i)(marketMode\s*[:=]\s*['"])MHI(['"])""", r"\1OTC\2", js)
    js = re.sub(r"""(?i)(nexusMarketMode['"]?\s*[,)]\s*['"])MHI(['"])""", r"\1OTC\2", js)
    app_js.write_text(js, encoding="utf-8")


# 4: a identidade criptográfica já existente precisa permanecer no Android Keystore.
identity_text = identity.read_text(encoding="utf-8")
if "AndroidKeyStore" not in identity_text or "PURPOSE_SIGN" not in identity_text or "SHA256withECDSA" not in identity_text:
    raise SystemExit("NexusDeviceIdentity sem identidade de assinatura no Android Keystore")

# 2, 5 e 7: classes de integridade/runtime e atualizador autenticado.
overlay = Path("apk-security")
for name in ("NexusAppIntegrity.java", "NexusRuntimeGuard.java", "NexusUpdateManager.java", "NexusRequestSigner.java"):
    source = overlay / name
    if not source.exists():
        raise SystemExit(f"Overlay de segurança ausente: {source}")
    shutil.copy2(source, java_dir / name)

# 8,5+: prova criptográfica por aparelho nas rotas móveis. O patch mantém o item 8 de rede intocado.
patcher = Path("scripts/patch-cloud-device-proof.py")
if not patcher.exists():
    raise SystemExit(f"Patch de device proof ausente: {patcher}")
subprocess.run([sys.executable, str(patcher), str(root)], check=True)

# 6: regras mínimas para manter a ponte JS e serviços chamados por reflexão/manifest.
rules = proguard.read_text(encoding="utf-8")
extra = """
# NEXUS v6.7.62 security hardening
-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.nexus.binarysignals.MainActivity$NexusBridge { *; }
-keep class com.nexus.binarysignals.NexusFirebaseMessagingService { *; }
"""
if "NEXUS v6.7.62 security hardening" not in rules:
    proguard.write_text(rules.rstrip() + "\n" + extra, encoding="utf-8")

checks = {
    "bridge_restricted": "isTrustedWebUrl" in main.read_text(encoding="utf-8")
                         and "frame-src 'none'" in index_html.read_text(encoding="utf-8"),
    "site_with_fallback": 'webView.loadUrl("https://nexusbinary.up.railway.app/")' in main.read_text(encoding="utf-8")
                          and "showLocalFallback" in main.read_text(encoding="utf-8"),
    "official_cert": "NexusAppIntegrity.isSignatureValid" in main.read_text(encoding="utf-8"),
    "debug_disabled": "setWebContentsDebuggingEnabled(false)" in main.read_text(encoding="utf-8")
                      and "debuggable false" in gradle.read_text(encoding="utf-8")
                      and 'android:debuggable=' not in manifest.read_text(encoding="utf-8"),
    "keystore_identity": "AndroidKeyStore" in identity_text and "PURPOSE_SIGN" in identity_text,
    "runtime_guard": "NexusRuntimeGuard.isRuntimeTrusted" in main.read_text(encoding="utf-8"),
    "r8": "minifyEnabled true" in gradle.read_text(encoding="utf-8"),
    "signed_update": "fetchAndVerifyProof" in (java_dir / "NexusUpdateManager.java").read_text(encoding="utf-8")
                     and "hasOfficialPackageSignature" in (java_dir / "NexusUpdateManager.java").read_text(encoding="utf-8"),
    "device_request_proof": "NexusRequestSigner" in (java_dir / "CloudClient.java").read_text(encoding="utf-8")
                            and "/mobile-api/user-snapshot" in (java_dir / "CloudClient.java").read_text(encoding="utf-8")
                            and (java_dir / "NexusRequestSigner.java").exists(),
    "admin_commercial_ui": (assets_dir / "admin-accounts.js").exists()
                           and "admin-accounts.js" in index_html.read_text(encoding="utf-8")
                           and "getAdminAccounts()" in main.read_text(encoding="utf-8")
                           and "/web-api/admin/accounts" in main.read_text(encoding="utf-8"),
    "update_reentry_reminder": "webView.postDelayed(() -> { if (updateManager != null) updateManager.checkNow(); }, 1800);" not in main.read_text(encoding="utf-8")
                               and "updateManager.checkNow();" in main.read_text(encoding="utf-8"),
    "item8_unchanged": 'android:networkSecurityConfig=' not in manifest.read_text(encoding="utf-8"),
}
if not all(checks.values()):
    raise SystemExit(f"Hardening incompleto: {checks}")

print(f"Hardened NEXUS Android {version_name} ({version_code}); {checks}")
