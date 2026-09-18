package com.nexus.binarysignals;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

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
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

public final class NexusUpdateManager {
    private static final String APK_NAME = "nexus-update.apk";
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private final AtomicBoolean checkRunning = new AtomicBoolean(false);
    private final AtomicBoolean promptVisible = new AtomicBoolean(false);
    private final Activity activity;
    private final OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .callTimeout(2, TimeUnit.MINUTES)
            .retryOnConnectionFailure(true)
            .build();

    public NexusUpdateManager(Activity activity) { this.activity = activity; }

    public void checkNow() {
        if (promptVisible.get() || !checkRunning.compareAndSet(false, true)) return;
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

                    activity.runOnUiThread(() -> {
                        if (activity.isFinishing() || (Build.VERSION.SDK_INT >= 17 && activity.isDestroyed())) return;
                        if (!promptVisible.compareAndSet(false, true)) return;
                        showUpdateDialog(latestVersion, downloadUrl, notes);
                    });
                }
            } catch (Exception ignored) {
            } finally {
                checkRunning.set(false);
            }
        });
    }

    private void showUpdateDialog(String versionName, String downloadUrl, String notes) {
        if (activity.isFinishing() || (Build.VERSION.SDK_INT >= 17 && activity.isDestroyed())) return;

        final Dialog dialog = new Dialog(activity);
        dialog.setOnDismissListener(d -> promptVisible.set(false));
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(true);

        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(26), dp(22), dp(26), dp(22));
        card.setBackground(roundedBackground("#08111F", 26, "#18DDF5", 1));

        LinearLayout brandRow = new LinearLayout(activity);
        brandRow.setOrientation(LinearLayout.HORIZONTAL);
        brandRow.setGravity(Gravity.CENTER_VERTICAL);

        ImageView logo = new ImageView(activity);
        try {
            logo.setImageDrawable(activity.getApplicationInfo().loadIcon(activity.getPackageManager()));
        } catch (Exception ignored) {
        }
        LinearLayout.LayoutParams logoParams = new LinearLayout.LayoutParams(dp(52), dp(52));
        logoParams.setMarginEnd(dp(12));
        brandRow.addView(logo, logoParams);

        LinearLayout brandCopy = new LinearLayout(activity);
        brandCopy.setOrientation(LinearLayout.VERTICAL);

        TextView brand = label("NEXUS", 17, Color.WHITE, true);
        brand.setLetterSpacing(0.08f);
        brandCopy.addView(brand);

        TextView intelligence = label("BINARY INTELLIGENCE", 10, Color.parseColor("#73DDF2"), true);
        intelligence.setLetterSpacing(0.16f);
        brandCopy.addView(intelligence);

        brandRow.addView(brandCopy, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        card.addView(brandRow);

        View divider = new View(activity);
        divider.setBackgroundColor(Color.parseColor("#284354"));
        LinearLayout.LayoutParams dividerParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(1));
        dividerParams.setMargins(0, dp(18), 0, dp(22));
        card.addView(divider, dividerParams);

        String titleText = versionName.isEmpty()
                ? "Nova versão disponível"
                : "NEXUS " + versionName + " disponível";
        TextView title = label(titleText, 25, Color.WHITE, true);
        title.setLineSpacing(0f, 1.06f);
        card.addView(title);

        TextView official = label("ATUALIZAÇÃO OFICIAL • NEXUS", 10, Color.parseColor("#1DE7F5"), true);
        official.setLetterSpacing(0.10f);
        LinearLayout.LayoutParams officialParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        officialParams.setMargins(0, dp(10), 0, dp(14));
        card.addView(official, officialParams);

        TextView intro = label("Uma atualização oficial do NEXUS está disponível.", 16,
                Color.parseColor("#EEF5FA"), false);
        intro.setLineSpacing(dp(2), 1.08f);
        card.addView(intro);

        String cleanNotes = notes == null ? "" : notes.trim();
        if (!cleanNotes.isEmpty()) {
            TextView noteView = label(cleanNotes, 15, Color.parseColor("#E4EDF4"), false);
            noteView.setLineSpacing(dp(2), 1.10f);
            LinearLayout.LayoutParams noteParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            noteParams.setMargins(0, dp(15), 0, 0);
            card.addView(noteView, noteParams);
        }

        TextView provenance = label("Este aviso foi gerado pelo próprio aplicativo NEXUS. A atualização é validada antes da instalação.",
                12, Color.parseColor("#8EA6B7"), false);
        provenance.setLineSpacing(dp(1), 1.10f);
        LinearLayout.LayoutParams provenanceParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        provenanceParams.setMargins(0, dp(16), 0, 0);
        card.addView(provenance, provenanceParams);

        TextView question = label("Deseja atualizar agora?", 16, Color.WHITE, true);
        LinearLayout.LayoutParams questionParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        questionParams.setMargins(0, dp(20), 0, dp(18));
        card.addView(question, questionParams);

        LinearLayout buttons = new LinearLayout(activity);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setGravity(Gravity.CENTER);

        TextView later = actionButton("AGORA NÃO", false);
        later.setOnClickListener(v -> dialog.dismiss());
        LinearLayout.LayoutParams laterParams = new LinearLayout.LayoutParams(0, dp(54), 1f);
        laterParams.setMarginEnd(dp(8));
        buttons.addView(later, laterParams);

        TextView update = actionButton("ATUALIZAR", true);
        update.setOnClickListener(v -> {
            dialog.dismiss();
            downloadAndInstall(downloadUrl);
        });
        LinearLayout.LayoutParams updateParams = new LinearLayout.LayoutParams(0, dp(54), 1f);
        updateParams.setMarginStart(dp(8));
        buttons.addView(update, updateParams);

        card.addView(buttons);
        dialog.setContentView(card);

        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawableResource(android.R.color.transparent);
            WindowManager.LayoutParams attrs = window.getAttributes();
            attrs.dimAmount = 0.86f;
            window.setAttributes(attrs);
            window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        }

        dialog.setOnShowListener(d -> {
            Window w = dialog.getWindow();
            if (w == null) return;
            DisplayMetrics metrics = activity.getResources().getDisplayMetrics();
            int maxWidth = dp(560);
            int target = Math.min((int) (metrics.widthPixels * 0.90f), maxWidth);
            w.setLayout(target, WindowManager.LayoutParams.WRAP_CONTENT);
        });

        dialog.show();
    }

    private TextView label(String text, int sp, int color, boolean bold) {
        TextView view = new TextView(activity);
        view.setText(text);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        view.setTextColor(color);
        view.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        return view;
    }

    private TextView actionButton(String text, boolean primary) {
        TextView button = label(text, 14, primary ? Color.parseColor("#03131B") : Color.parseColor("#B8C7D4"), true);
        button.setGravity(Gravity.CENTER);
        button.setAllCaps(false);
        button.setText(text);
        button.setClickable(true);
        button.setFocusable(true);
        button.setBackground(roundedBackground(
                primary ? "#38D7F4" : "#1B2737",
                15,
                primary ? "#67EDFF" : "#405166",
                1));
        return button;
    }

    private GradientDrawable roundedBackground(String fill, int radiusDp, String stroke, int strokeDp) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(Color.parseColor(fill));
        drawable.setCornerRadius(dp(radiusDp));
        if (stroke != null && !stroke.isEmpty() && strokeDp > 0) {
            drawable.setStroke(dp(strokeDp), Color.parseColor(stroke));
        }
        return drawable;
    }

    private int dp(int value) {
        float density = activity.getResources().getDisplayMetrics().density;
        return Math.round(value * density);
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
