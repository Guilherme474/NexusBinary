package com.nexus.binarysignals;

import android.util.Base64;

import java.io.IOException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Locale;

import okhttp3.Interceptor;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.Buffer;

final class NexusRequestSigner implements Interceptor {
    private static final String PROTOCOL = "NEXUS-REQ-V1";
    private static final SecureRandom RANDOM = new SecureRandom();

    private final NexusDeviceIdentity identity;
    private volatile boolean enabled = false;
    private volatile String keyId = "";
    private volatile long clockOffsetMs = 0L;

    NexusRequestSigner(NexusDeviceIdentity identity) {
        this.identity = identity;
    }

    void activate(String keyId, long serverTimeMs) {
        String id = keyId == null ? "" : keyId.trim().toLowerCase(Locale.US);
        if (!id.matches("[a-f0-9]{64}")) {
            disable();
            return;
        }
        this.keyId = id;
        setServerTime(serverTimeMs);
        this.enabled = true;
    }

    void setServerTime(long serverTimeMs) {
        if (serverTimeMs > 0L) this.clockOffsetMs = serverTimeMs - System.currentTimeMillis();
    }

    void disable() {
        this.enabled = false;
        this.keyId = "";
        this.clockOffsetMs = 0L;
    }

    boolean isEnabled() {
        return enabled && !keyId.isEmpty();
    }

    String keyId() {
        return keyId;
    }

    @Override
    public Response intercept(Chain chain) throws IOException {
        Request request = chain.request();
        if (!shouldSign(request)) return chain.proceed(request);

        try {
            String bodyHash = sha256Hex(requestBodyBytes(request.body()));
            String timestamp = Long.toString(System.currentTimeMillis() + clockOffsetMs);
            String nonce = nonce();
            String target = request.url().encodedPath();
            String query = request.url().encodedQuery();
            if (query != null && !query.isEmpty()) target += "?" + query;

            String canonical = PROTOCOL + "\n"
                    + keyId + "\n"
                    + timestamp + "\n"
                    + nonce + "\n"
                    + request.method().toUpperCase(Locale.US) + "\n"
                    + target + "\n"
                    + bodyHash;

            String signature = identity.sign(canonical);
            Request signed = request.newBuilder()
                    .header("X-NEXUS-Proof-Version", "1")
                    .header("X-NEXUS-Key-Id", keyId)
                    .header("X-NEXUS-Request-Time", timestamp)
                    .header("X-NEXUS-Request-Nonce", nonce)
                    .header("X-NEXUS-Content-SHA256", bodyHash)
                    .header("X-NEXUS-Request-Signature", signature)
                    .header("X-NEXUS-App-Version-Code", Integer.toString(BuildConfig.VERSION_CODE))
                    .build();
            return chain.proceed(signed);
        } catch (Exception e) {
            throw new IOException("NEXUS device request proof failed", e);
        }
    }

    private boolean shouldSign(Request request) {
        if (!isEnabled()) return false;
        String auth = request.header("Authorization");
        if (auth == null || !auth.startsWith("Bearer ")) return false;
        String path = request.url().encodedPath();
        if (!path.startsWith("/mobile-api/")) return false;
        return !path.equals("/mobile-api/device-proof/challenge")
                && !path.equals("/mobile-api/device-proof/activate");
    }

    private static byte[] requestBodyBytes(RequestBody body) throws IOException {
        if (body == null) return new byte[0];
        if (body.isDuplex() || body.isOneShot()) throw new IOException("Unsupported request body for signed request");
        Buffer buffer = new Buffer();
        body.writeTo(buffer);
        return buffer.readByteArray();
    }

    private static String nonce() {
        byte[] bytes = new byte[18];
        RANDOM.nextBytes(bytes);
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private static String sha256Hex(byte[] value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value == null ? new byte[0] : value);
        StringBuilder out = new StringBuilder(digest.length * 2);
        for (byte b : digest) out.append(String.format(Locale.US, "%02x", b));
        return out.toString();
    }
}
