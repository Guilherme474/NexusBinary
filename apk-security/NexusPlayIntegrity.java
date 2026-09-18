package com.nexus.binarysignals;

import android.content.Context;

import com.google.android.play.core.integrity.IntegrityManager;
import com.google.android.play.core.integrity.IntegrityManagerFactory;
import com.google.android.play.core.integrity.IntegrityTokenRequest;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

final class NexusPlayIntegrity {
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");

    private NexusPlayIntegrity() {}

    static void refresh(Context context, String firebaseIdToken) {
        if (context == null || firebaseIdToken == null || firebaseIdToken.trim().isEmpty()) return;
        if (BuildConfig.NEXUS_PLAY_PROJECT_NUMBER <= 0L) return;

        Context app = context.getApplicationContext();
        String token = firebaseIdToken.trim();

        new Thread(() -> {
            try {
                NexusDeviceIdentity identity = new NexusDeviceIdentity(app);
                OkHttpClient http = new OkHttpClient.Builder()
                        .connectTimeout(12, TimeUnit.SECONDS)
                        .readTimeout(18, TimeUnit.SECONDS)
                        .callTimeout(25, TimeUnit.SECONDS)
                        .addInterceptor(new NexusSecurityInterceptor(identity, () -> token))
                        .build();

                JSONObject challengeBody = new JSONObject();
                challengeBody.put("deviceId", identity.deviceId());
                challengeBody.put("publicKey", identity.publicKeyBase64());

                Request challengeRequest = new Request.Builder()
                        .url(BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/integrity/challenge")
                        .post(RequestBody.create(challengeBody.toString(), JSON))
                        .build();

                String nonce;
                try (Response response = http.newCall(challengeRequest).execute()) {
                    if (!response.isSuccessful() || response.body() == null) return;
                    JSONObject body = new JSONObject(response.body().string());
                    nonce = body.optString("nonce", "").trim();
                }
                if (nonce.length() < 16) return;

                IntegrityManager manager = IntegrityManagerFactory.create(app);
                IntegrityTokenRequest integrityRequest = IntegrityTokenRequest.builder()
                        .setNonce(nonce)
                        .setCloudProjectNumber(BuildConfig.NEXUS_PLAY_PROJECT_NUMBER)
                        .build();

                manager.requestIntegrityToken(integrityRequest)
                        .addOnSuccessListener(result -> {
                            try {
                                JSONObject verifyBody = new JSONObject();
                                verifyBody.put("deviceId", identity.deviceId());
                                verifyBody.put("nonce", nonce);
                                verifyBody.put("integrityToken", result.token());

                                Request verifyRequest = new Request.Builder()
                                        .url(BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/integrity/verify")
                                        .post(RequestBody.create(verifyBody.toString(), JSON))
                                        .build();
                                http.newCall(verifyRequest).enqueue(new okhttp3.Callback() {
                                    @Override
                                    public void onFailure(okhttp3.Call call, java.io.IOException e) {}

                                    @Override
                                    public void onResponse(okhttp3.Call call, Response response) {
                                        try (Response ignored = response) {}
                                    }
                                });
                            } catch (Exception ignored) {
                            }
                        })
                        .addOnFailureListener(ignored -> {});
            } catch (Exception ignored) {
            }
        }, "nexus-play-integrity").start();
    }
}
