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
index_html = app / "src/main/assets/index.html"

for p in (java_dir, manifest, gradle, proguard, main, identity, index_html):
    if not p.exists():
        raise SystemExit(f"Arquivo esperado ausente: {p}")

version_name = os.getenv("NEXUS_SECURE_VERSION_NAME", "6.7.58")
version_code = os.getenv("NEXUS_SECURE_VERSION_CODE", "6758")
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
if "NEXUS_CERT_SHA256" not in g:
    if cloud_url_line not in g:
        raise SystemExit("NEXUS_CLOUD_URL não encontrado no Gradle")
    g = g.replace(cloud_url_line, cloud_url_line + "\n" + cert_line)
else:
    g = re.sub(r'(?m)^\s*buildConfigField\s+"String",\s*"NEXUS_CERT_SHA256".*$', cert_line, g)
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
if "import android.net.Uri;" not in t:
    t = t.replace("import android.graphics.Color;", "import android.graphics.Color;\nimport android.net.Uri;")
if "import android.webkit.WebResourceRequest;" not in t:
    t = t.replace("import android.webkit.JavascriptInterface;", "import android.webkit.JavascriptInterface;\nimport android.webkit.WebResourceRequest;")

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

main.write_text(t, encoding="utf-8")

# Impede iframes/objects de terceiros de herdarem acesso ao JavascriptInterface.
h = index_html.read_text(encoding="utf-8")
csp = '<meta http-equiv="Content-Security-Policy" content="frame-src \'none\'; object-src \'none\'; base-uri \'none\';">'
if csp not in h:
    if "<head>" in h:
        h = h.replace("<head>", "<head>\n  " + csp, 1)
    else:
        raise SystemExit("<head> não encontrado")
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
# NEXUS v6.7.58 security hardening
-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.nexus.binarysignals.MainActivity$NexusBridge { *; }
-keep class com.nexus.binarysignals.NexusFirebaseMessagingService { *; }
"""
if "NEXUS v6.7.58 security hardening" not in rules:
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
    "item8_unchanged": 'android:networkSecurityConfig=' not in manifest.read_text(encoding="utf-8"),
}
if not all(checks.values()):
    raise SystemExit(f"Hardening incompleto: {checks}")

print(f"Hardened NEXUS Android {version_name} ({version_code}); {checks}")
