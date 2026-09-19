package com.nexus.binarysignals;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;

import java.security.MessageDigest;
import java.util.Locale;

final class NexusAppIntegrity {
    private NexusAppIntegrity() {}

    static boolean isSignatureValid(Context context) {
        String expected = BuildConfig.NEXUS_CERT_SHA256 == null ? "" : BuildConfig.NEXUS_CERT_SHA256.trim();
        if (expected.isEmpty()) return false;

        try {
            PackageManager pm = context.getPackageManager();
            PackageInfo info;
            Signature[] signatures;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info = pm.getPackageInfo(context.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
                if (info.signingInfo == null) return false;
                signatures = info.signingInfo.hasMultipleSigners()
                        ? info.signingInfo.getApkContentsSigners()
                        : info.signingInfo.getSigningCertificateHistory();
            } else {
                info = pm.getPackageInfo(context.getPackageName(), PackageManager.GET_SIGNATURES);
                signatures = info.signatures;
            }

            if (signatures == null || signatures.length == 0) return false;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            for (Signature signature : signatures) {
                String actual = hex(md.digest(signature.toByteArray()));
                if (expected.equalsIgnoreCase(actual)) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.US, "%02X", b));
        return sb.toString();
    }
}

