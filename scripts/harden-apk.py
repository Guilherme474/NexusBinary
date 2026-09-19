#!/usr/bin/env python3
from pathlib import Path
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

# 2, 3 e 6: certificado oficial, build não-debug e R8/ProGuard.
g = gradle.read_text(encoding="utf-8")
g = re.sub(r'versionCode\s+\d+', f'versionCode {version_code}', g, count=1)
g = re.sub(r'versionName\s+"[^"]+"', f'versionName "{version_name}"', g, count=1)
cloud_url_line = '        buildConfigField "String", "NEXUS_CLOUD_URL", "\\"https://nexusbinary-production.up.railway.app\\""'
cert_line = f'        buildConfigField "String", "NEXUS_CERT_SHA256", "\\"{cert_sha}\\""'
update_cert_b64 = os.getenv("NEXUS_UPDATE_CERT_B64", "").strip()
if not update_cert_b64:
    raise SystemExit("NEXUS_UPDATE_CERT_B64 ausente")
update_cert_line = f'        buildConfigField "String", "NEXUS_UPDATE_CERT_B64", "\\"{update_cert_b64}\\""'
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
gradle.write_text(g, encoding="utf-8")

m = manifest.read_text(encoding="utf-8")
# O release fica explicitamente não-debugável no build.gradle. Não hardcodar
# android:debuggable no Manifest evita o erro fatal HardcodedDebugMode do Android Lint.
m = re.sub(r'\s*android:debuggable="[^"]+"', '', m)
manifest.write_text(m, encoding="utf-8")

# 1: o bridge continua compatível com o JS atual, mas a WebView só navega
# dentro do conteúdo empacotado ou do site oficial. URLs externas saem da WebView.
t = main.read_text(encoding="utf-8")
# A checagem de atualização já acontece no onResume. Remove a segunda checagem
# atrasada do onCreate para não reabrir o modal na mesma entrada do aplicativo.
t = t.replace('        webView.postDelayed(() -> { if (updateManager != null) updateManager.checkNow(); }, 1800);\n', '')
if "import android.net.Uri;" not in t:
    t = t.replace("import android.graphics.Color;", "import android.graphics.Color;\nimport android.net.Uri;")
if "import android.webkit.WebResourceRequest;" not in t:
    t = t.replace("import android.webkit.JavascriptInterface;", "import android.webkit.JavascriptInterface;\nimport android.webkit.WebResourceRequest;")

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
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (!isTrustedWebUrl(url)) {
                    try { view.removeJavascriptInterface("NexusAndroid"); } catch (Exception ignored) {}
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

main.write_text(t, encoding="utf-8")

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
, update_cert_line, g)
g = g.replace("minifyEnabled false", "minifyEnabled true\n            shrinkResources true\n            debuggable false")
gradle.write_text(g, encoding="utf-8")

m = manifest.read_text(encoding="utf-8")
# O release fica explicitamente não-debugável no build.gradle. Não hardcodar
# android:debuggable no Manifest evita o erro fatal HardcodedDebugMode do Android Lint.
m = re.sub(r'\s*android:debuggable="[^"]+"', '', m)
manifest.write_text(m, encoding="utf-8")

# 1: o bridge continua compatível com o JS atual, mas a WebView só navega
# dentro do conteúdo empacotado ou do site oficial. URLs externas saem da WebView.
t = main.read_text(encoding="utf-8")
# A checagem de atualização já acontece no onResume. Remove a segunda checagem
# atrasada do onCreate para não reabrir o modal na mesma entrada do aplicativo.
t = t.replace('        webView.postDelayed(() -> { if (updateManager != null) updateManager.checkNow(); }, 1800);\n', '')
if "import android.net.Uri;" not in t:
    t = t.replace("import android.graphics.Color;", "import android.graphics.Color;\nimport android.net.Uri;")
if "import android.webkit.WebResourceRequest;" not in t:
    t = t.replace("import android.webkit.JavascriptInterface;", "import android.webkit.JavascriptInterface;\nimport android.webkit.WebResourceRequest;")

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
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (!isTrustedWebUrl(url)) {
                    try { view.removeJavascriptInterface("NexusAndroid"); } catch (Exception ignored) {}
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

main.write_text(t, encoding="utf-8")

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
