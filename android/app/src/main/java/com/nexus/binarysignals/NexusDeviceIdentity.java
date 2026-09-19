package com.nexus.binarysignals;

import android.content.Context;
import android.provider.Settings;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.MessageDigest;

final class NexusDeviceIdentity {
    private static final String KS = "AndroidKeyStore";
    private static final String ALIAS = "nexus_device_signing_v1";
    private final Context context;

    NexusDeviceIdentity(Context context) { this.context = context.getApplicationContext(); }

    String deviceId() {
        String androidId = Settings.Secure.getString(context.getContentResolver(), Settings.Secure.ANDROID_ID);
        if (androidId == null || androidId.trim().isEmpty()) androidId = "unknown-" + android.os.Build.MODEL;
        return androidId.trim();
    }

    String publicKeyBase64() throws Exception {
        return Base64.encodeToString(getOrCreate().getPublic().getEncoded(), Base64.NO_WRAP);
    }

    String sign(String challenge) throws Exception {
        Signature s = Signature.getInstance("SHA256withECDSA");
        s.initSign(getOrCreate().getPrivate());
        s.update(String.valueOf(challenge).getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(s.sign(), Base64.NO_WRAP);
    }

    private KeyPair getOrCreate() throws Exception {
        KeyStore ks = KeyStore.getInstance(KS); ks.load(null);
        if (ks.containsAlias(ALIAS)) return new KeyPair(ks.getCertificate(ALIAS).getPublicKey(), (PrivateKey)ks.getKey(ALIAS, null));
        KeyPairGenerator gen = KeyPairGenerator.getInstance("EC", KS);
        gen.initialize(new android.security.keystore.KeyGenParameterSpec.Builder(ALIAS,
                android.security.keystore.KeyProperties.PURPOSE_SIGN)
                .setDigests(android.security.keystore.KeyProperties.DIGEST_SHA256)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .build());
        return gen.generateKeyPair();
    }
}
