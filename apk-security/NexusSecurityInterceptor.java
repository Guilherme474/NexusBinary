package com.nexus.binarysignals;

import java.io.IOException;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.function.Supplier;

import okhttp3.Interceptor;
import okhttp3.Request;
import okhttp3.Response;
import okio.Buffer;

final class NexusSecurityInterceptor implements Interceptor {
    private final NexusDeviceIdentity identity;
    private final Supplier<String> tokenSupplier;

    NexusSecurityInterceptor(NexusDeviceIdentity identity, Supplier<String> tokenSupplier) {
        this.identity = identity;
        this.tokenSupplier = tokenSupplier;
    }

    @Override
    public Response intercept(Chain chain) throws IOException {
        Request request = chain.request();
        Request.Builder builder = request.newBuilder();

        try {
            if (request.url().toString().startsWith(BuildConfig.NEXUS_CLOUD_URL)) {
                long timestamp = System.currentTimeMillis();
                String nonce = UUID.randomUUID().toString().replace("-", "");
                String bodyHash = requestBodySha256(request);
                String canonical = request.method() + "\n"
                        + request.url().encodedPath() + "\n"
                        + timestamp + "\n"
                        + nonce + "\n"
                        + bodyHash;

                builder.header("X-Nexus-Device-Id", identity.deviceId());
                builder.header("X-Nexus-Public-Key", identity.publicKeyBase64());
                builder.header("X-Nexus-Timestamp", String.valueOf(timestamp));
                builder.header("X-Nexus-Nonce", nonce);
                builder.header("X-Nexus-Body-Sha256", bodyHash);
                builder.header("X-Nexus-Signature", identity.sign(canonical));
                builder.header("X-Request-Id", nonce);

                String token = tokenSupplier == null ? "" : tokenSupplier.get();
                if (token != null && !token.trim().isEmpty()) {
                    builder.header("Authorization", "Bearer " + token.trim());
                }
            }
        } catch (Exception e) {
            throw new IOException("nexus_device_signature_failed", e);
        }

        return chain.proceed(builder.build());
    }

    private static String requestBodySha256(Request request) throws Exception {
        byte[] data = new byte[0];
        if (request.body() != null) {
            Buffer buffer = new Buffer();
            request.body().writeTo(buffer);
            data = buffer.readByteArray();
        }
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format(java.util.Locale.US, "%02x", b));
        return sb.toString();
    }
}
