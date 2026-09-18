#!/usr/bin/env python3
from pathlib import Path
import json
import os
import re
import shutil
import sys

root = Path(sys.argv[1] if len(sys.argv) > 1 else "NexusBinary_v6_7_46")
app = root / "app"
java_dir = app / "src/main/java/com/nexus/binarysignals"
manifest = app / "src/main/AndroidManifest.xml"
gradle = app / "build.gradle"
proguard = app / "proguard-rules.pro"
google_services = app / "google-services.json"

for p in (java_dir, manifest, gradle, proguard):
    if not p.exists():
        raise SystemExit(f"Arquivo esperado ausente: {p}")

version_name = os.getenv("NEXUS_SECURE_VERSION_NAME", "6.7.53")
version_code = os.getenv("NEXUS_SECURE_VERSION_CODE", "109")
cert_sha = os.getenv("NEXUS_CERT_SHA256", "").replace(":", "").strip().upper()
if not cert_sha:
    raise SystemExit("NEXUS_CERT_SHA256 ausente")

project_number = 0
try:
    project_number = int(json.loads(google_services.read_text(encoding="utf-8"))["project_info"]["project_number"])
except Exception:
    project_number = int(os.getenv("NEXUS_PLAY_PROJECT_NUMBER", "0") or "0")

g = gradle.read_text(encoding="utf-8")
g = re.sub(r'versionCode\s+\d+', f'versionCode {version_code}', g, count=1)
g = re.sub(r'versionName\s+"[^"]+"', f'versionName "{version_name}"', g, count=1)

legacy_key_block = '''        def nexusCloudKey = (System.getenv("NEXUS_CLOUD_API_KEY") ?: System.getenv("NEXUS_API_KEY") ?: "").trim()
        def nexusCloudKeyEscaped = nexusCloudKey
                .replace("\\\\", "\\\\\\\\")
                .replace("\\\"", "\\\\\"")
'''
g = g.replace(legacy_key_block, "")
g = re.sub(
    r'(?m)^\s*buildConfigField\s+"String",\s*"NEXUS_CLOUD_API_KEY".*$',
    '        buildConfigField "String", "NEXUS_CLOUD_API_KEY", "\\\"\\\""',
    g,
)

cloud_url_line = '        buildConfigField "String", "NEXUS_CLOUD_URL", "\\"https://nexusbinary-production.up.railway.app\\""'
if 'NEXUS_CERT_SHA256' not in g:
    g = g.replace(
        cloud_url_line,
        cloud_url_line
        + f'\n        buildConfigField "String", "NEXUS_CERT_SHA256", "\\"{cert_sha}\\""'
        + f'\n        buildConfigField "long", "NEXUS_PLAY_PROJECT_NUMBER", "{project_number}L"'
    )

g = g.replace("minifyEnabled false", "minifyEnabled true\n            shrinkResources true")
if "com.google.android.play:integrity" not in g:
    g = g.replace("dependencies {", "dependencies {\n    implementation 'com.google.android.play:integrity:1.4.0'")
gradle.write_text(g, encoding="utf-8")

m = manifest.read_text(encoding="utf-8")
if 'android:networkSecurityConfig=' not in m:
    m = m.replace(
        'android:usesCleartextTraffic="false"',
        'android:usesCleartextTraffic="false"\n        android:networkSecurityConfig="@xml/network_security_config"'
    )
if 'android:debuggable=' not in m:
    m = m.replace('android:allowBackup="false"', 'android:allowBackup="false"\n        android:debuggable="false"')
manifest.write_text(m, encoding="utf-8")

main = java_dir / "MainActivity.java"
t = main.read_text(encoding="utf-8")
if "NexusAppIntegrity.isSignatureValid" not in t:
    t = t.replace(
        "super.onCreate(savedInstanceState);",
        "super.onCreate(savedInstanceState);\n        if (!NexusAppIntegrity.isSignatureValid(this)) { finishAndRemoveTask(); return; }"
    )
if "setWebContentsDebuggingEnabled(false)" not in t:
    t = t.replace(
        "WebSettings s = webView.getSettings();",
        "WebView.setWebContentsDebuggingEnabled(false);\n        WebSettings s = webView.getSettings();"
    )
t = t.replace("s.setAllowContentAccess(true);", "s.setAllowContentAccess(false);")
if "setAllowFileAccessFromFileURLs(false)" not in t:
    t = t.replace(
        "s.setAllowFileAccess(true);",
        "s.setAllowFileAccess(true);\n        s.setAllowFileAccessFromFileURLs(false);\n        s.setAllowUniversalAccessFromFileURLs(false);"
    )
if "MIXED_CONTENT_NEVER_ALLOW" not in t:
    t = t.replace(
        "s.setMediaPlaybackRequiresUserGesture(false);",
        "s.setMediaPlaybackRequiresUserGesture(false);\n        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);"
    )
main.write_text(t, encoding="utf-8")

cloud = java_dir / "CloudClient.java"
c = cloud.read_text(encoding="utf-8")
c = c.replace('"/api/', '"/mobile-api/')
if "NexusSecurityInterceptor" not in c:
    c = c.replace(
        ".retryOnConnectionFailure(true)\n                .build();",
        ".retryOnConnectionFailure(true)\n                .addInterceptor(new NexusSecurityInterceptor(deviceIdentity, () -> firebaseIdToken))\n                .build();"
    )
if "NexusPlayIntegrity.refresh" not in c:
    c = re.sub(
        r'(?m)^(\s*)(?:this\.)?firebaseIdToken\s*=\s*token\s*==\s*null\s*\?\s*""\s*:\s*token\.trim\(\);',
        lambda m: m.group(0) + f'\n{m.group(1)}if (!firebaseIdToken.isEmpty()) NexusPlayIntegrity.refresh(webView.getContext(), firebaseIdToken);',
        c,
        count=1,
    )
cloud.write_text(c, encoding="utf-8")

upd = java_dir / "NexusUpdateManager.java"
u = upd.read_text(encoding="utf-8").replace('"/api/app-update"', '"/mobile-api/app-update"')
upd.write_text(u, encoding="utf-8")

overlay = Path("apk-security")
for name in ("NexusSecurityInterceptor.java", "NexusAppIntegrity.java", "NexusPlayIntegrity.java"):
    shutil.copy2(overlay / name, java_dir / name)

rules = proguard.read_text(encoding="utf-8")
extra = """
# NEXUS v6.7.53 security hardening
-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.nexus.binarysignals.MainActivity$NexusBridge { *; }
-keep class com.nexus.binarysignals.NexusFirebaseMessagingService { *; }
"""
if "NEXUS v6.7.53 security hardening" not in rules:
    proguard.write_text(rules.rstrip() + "\n" + extra, encoding="utf-8")

checks = {
    "cloud_secret_removed": 'NEXUS_CLOUD_API_KEY", "\\"\\"' in gradle.read_text(encoding="utf-8"),
    "mobile_routes": '"/mobile-api/' in cloud.read_text(encoding="utf-8"),
    "request_signing": "NexusSecurityInterceptor" in cloud.read_text(encoding="utf-8"),
    "app_signature_check": "NexusAppIntegrity.isSignatureValid" in main.read_text(encoding="utf-8"),
}
if not all(checks.values()):
    raise SystemExit(f"Hardening incompleto: {checks}")

print(f"Hardened NEXUS Android {version_name} ({version_code}); Play project {project_number}; {checks}")
