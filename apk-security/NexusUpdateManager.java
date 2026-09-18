package com.nexus.binarysignals;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;

import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.cert.CertificateFactory;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

public final class NexusUpdateManager {
    private static final String PREFS = "nexus_update";
    private static final String APK_NAME = "nexus-update.apk";
    private static final long PROMPT_INTERVAL_MS = 12L * 60L * 60L * 1000L;
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private final Activity activity;
    private final OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .callTimeout(2, TimeUnit.MINUTES)
            .retryOnConnectionFailure(true)
            .build();

    public NexusUpdateManager(Activity activity) { this.activity = activity; }

    public void checkNow() {
        EXECUTOR.execute(() -> {
            try {
                Request.Builder rb = new Request.Builder()
                        .url(BuildConfig.NEXUS_CLOUD_URL + "/api/app-update")
                        .get()
                        .header("Accept", "application/json")
                        .header("Cache-Control", "no-cache");
                String key = BuildConfig.NEXUS_CLOUD_API_KEY;
                if (key != null && !key.trim().isEmpty()) rb.header("X-NEXUS-Key", key.trim());

                try (Response response = http.newCall(rb.build()).execute()) {
                    if (!response.isSuccessful() || response.body() == null) return;
                    JSONObject json = new JSONObject(response.body().string());
                    int latestCode = json.optInt("versionCode", 0);
                    String latestVersion = json.optString("versionName", "").trim();
                    String downloadUrl = json.optString("downloadUrl", "").trim();
                    String notes = json.optString("notes", "Nova versão do NEXUS.").trim();
                    if (latestCode <= BuildConfig.VERSION_CODE || downloadUrl.isEmpty() || !downloadUrl.startsWith("https://")) return;

                    long now = System.currentTimeMillis();
                    android.content.SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                    int lastCode = prefs.getInt("last_prompt_code", 0);
                    long lastAt = prefs.getLong("last_prompt_at", 0L);
                    if (latestCode == lastCode && now - lastAt < PROMPT_INTERVAL_MS) return;
                    prefs.edit().putInt("last_prompt_code", latestCode).putLong("last_prompt_at", now).apply();
                    activity.runOnUiThread(() -> showUpdateDialog(latestVersion, downloadUrl, notes));
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void showUpdateDialog(String versionName, String downloadUrl, String notes) {
        if (activity.isFinishing() || (Build.VERSION.SDK_INT >= 17 && activity.isDestroyed())) return;
        String title = versionName.isEmpty() ? "Nova versão disponível" : "NEXUS " + versionName + " disponível";
        String message = "Uma atualização do NEXUS está disponível.\n\n" + notes + "\n\nDeseja atualizar agora?";
        new AlertDialog.Builder(activity)
                .setTitle(title)
                .setMessage(message)
                .setNegativeButton("Agora não", null)
                .setPositiveButton("Atualizar", (d, w) -> downloadAndInstall(downloadUrl))
                .show();
    }

    private void downloadAndInstall(String downloadUrl) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) {
            new AlertDialog.Builder(activity)
                    .setTitle("Permitir atualização")
                    .setMessage("Ative a permissão para o NEXUS instalar atualizações e depois volte ao aplicativo.")
                    .setNegativeButton("Cancelar", null)
                    .setPositiveButton("Abrir configuração", (d, w) -> {
                        try {
                            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + activity.getPackageName())));
                        } catch (Exception ignored) {
                        }
                    }).show();
            return;
        }

        final android.app.ProgressDialog progress = new android.app.ProgressDialog(activity);
        progress.setTitle("Atualizando NEXUS");
        progress.setMessage("Validando atualização oficial...");
        progress.setIndeterminate(true);
        progress.setCancelable(false);
        progress.show();

        EXECUTOR.execute(() -> {
            File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            File apk = new File(dir == null ? activity.getCacheDir() : dir, APK_NAME);
            try {
                UpdateProof proof = fetchAndVerifyProof(downloadUrl);
                MessageDigest apkDigest = MessageDigest.getInstance("SHA-256");

                Request request = new Request.Builder().url(downloadUrl).get().build();
                try (Response response = http.newCall(request).execute()) {
                    if (!response.isSuccessful() || response.body() == null) throw new Exception("HTTP " + response.code());
                    long total = response.body().contentLength();
                    try (InputStream in = response.body().byteStream(); FileOutputStream out = new FileOutputStream(apk)) {
                        byte[] buffer = new byte[64 * 1024];
                        long done = 0;
                        int read;
                        while ((read = in.read(buffer)) != -1) {
                            out.write(buffer, 0, read);
                            apkDigest.update(buffer, 0, read);
                            done += read;
                            if (total > 0) {
                                int pct = (int)Math.min(100, done * 100L / total);
                                activity.runOnUiThread(() -> {
                                    if (progress.isShowing()) {
                                        progress.setIndeterminate(false);
                                        progress.setProgress(pct);
                                        progress.setMessage("Baixando... " + pct + "%");
                                    }
                                });
                            }
                        }
                    }
                }

                if (!apk.isFile() || apk.length() < 10000) throw new Exception("APK inválido");
                String actualSha256 = hex(apkDigest.digest());
                if (!proof.sha256.equalsIgnoreCase(actualSha256)) throw new SecurityException("update_hash_mismatch");
                if (!hasOfficialPackageSignature(apk)) throw new SecurityException("update_certificate_mismatch");

                activity.runOnUiThread(() -> {
                    try { if (progress.isShowing()) progress.dismiss(); } catch (Exception ignored) {}
                    installApk(apk);
                });
            } catch (Exception e) {
                try { apk.delete(); } catch (Exception ignored) {}
                activity.runOnUiThread(() -> {
                    try { if (progress.isShowing()) progress.dismiss(); } catch (Exception ignored) {}
                    new AlertDialog.Builder(activity)
                            .setTitle("Atualização bloqueada")
                            .setMessage("A atualização não passou pela verificação de autenticidade do NEXUS e não será instalada.")
                            .setPositiveButton("OK", null).show();
                });
            }
        });
    }

    private UpdateProof fetchAndVerifyProof(String downloadUrl) throws Exception {
        String shaText = fetchText(downloadUrl + ".sha256").trim().toLowerCase(Locale.US);
        String signatureB64 = fetchText(downloadUrl + ".sha256.sig").trim();

        if (!shaText.matches("^[a-f0-9]{64}$")) throw new SecurityException("invalid_update_hash");
        byte[] signature = Base64.decode(signatureB64, Base64.DEFAULT);
        if (signature.length < 32) throw new SecurityException("invalid_update_signature");

        if (!verifyWithInstalledCertificate(shaText.getBytes(StandardCharsets.US_ASCII), signature)) {
            throw new SecurityException("untrusted_update_signature");
        }
        return new UpdateProof(shaText);
    }

    private String fetchText(String url) throws Exception {
        Request request = new Request.Builder().url(url).get().header("Cache-Control", "no-cache").build();
        try (Response response = http.newCall(request).execute()) {
            if (!response.isSuccessful() || response.body() == null) throw new Exception("HTTP " + response.code());
            String value = response.body().string();
            if (value.length() > 8192) throw new SecurityException("update_proof_too_large");
            return value;
        }
    }

    private boolean verifyWithInstalledCertificate(byte[] data, byte[] signatureBytes) {
        try {
            for (Signature signature : installedSignatures()) {
                PublicKey key = CertificateFactory.getInstance("X.509")
                        .generateCertificate(new ByteArrayInputStream(signature.toByteArray()))
                        .getPublicKey();
                String keyAlg = key.getAlgorithm();
                String algorithm = "EC".equalsIgnoreCase(keyAlg) || "ECDSA".equalsIgnoreCase(keyAlg)
                        ? "SHA256withECDSA" : "SHA256withRSA";
                java.security.Signature verifier = java.security.Signature.getInstance(algorithm);
                verifier.initVerify(key);
                verifier.update(data);
                if (verifier.verify(signatureBytes)) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private boolean hasOfficialPackageSignature(File apk) {
        try {
            PackageManager pm = activity.getPackageManager();
            PackageInfo archive;
            Signature[] archiveSignatures;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
                if (archive == null || archive.signingInfo == null) return false;
                archiveSignatures = archive.signingInfo.hasMultipleSigners()
                        ? archive.signingInfo.getApkContentsSigners()
                        : archive.signingInfo.getSigningCertificateHistory();
            } else {
                archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNATURES);
                if (archive == null) return false;
                archiveSignatures = archive.signatures;
            }
            if (archive == null || !activity.getPackageName().equals(archive.packageName)) return false;

            Set<String> installed = new HashSet<>();
            for (Signature signature : installedSignatures()) installed.add(certSha256(signature));
            if (archiveSignatures == null || archiveSignatures.length == 0) return false;
            for (Signature signature : archiveSignatures) {
                if (installed.contains(certSha256(signature))) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private Signature[] installedSignatures() throws Exception {
        PackageManager pm = activity.getPackageManager();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageInfo info = pm.getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
            if (info.signingInfo == null) return new Signature[0];
            return info.signingInfo.hasMultipleSigners()
                    ? info.signingInfo.getApkContentsSigners()
                    : info.signingInfo.getSigningCertificateHistory();
        }
        PackageInfo info = pm.getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNATURES);
        return info.signatures == null ? new Signature[0] : info.signatures;
    }

    private static String certSha256(Signature signature) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()));
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }

    private void installApk(File apk) {
        try {
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE, uri);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        } catch (Exception e) {
            new AlertDialog.Builder(activity)
                    .setTitle("Instalação indisponível")
                    .setMessage("Não foi possível abrir o instalador do Android.")
                    .setPositiveButton("OK", null).show();
        }
    }

    private static final class UpdateProof {
        final String sha256;
        UpdateProof(String sha256) { this.sha256 = sha256; }
    }
}
