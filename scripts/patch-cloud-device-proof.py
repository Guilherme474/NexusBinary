#!/usr/bin/env python3
from pathlib import Path
import re
import sys

root = Path(sys.argv[1])
java_dir = root / "app/src/main/java/com/nexus/binarysignals"
cloud = java_dir / "CloudClient.java"
if not cloud.exists():
    raise SystemExit(f"CloudClient ausente: {cloud}")

t = cloud.read_text(encoding="utf-8")

if "import java.util.concurrent.CopyOnWriteArrayList;" not in t:
    t = t.replace("import java.util.concurrent.Executors;", "import java.util.concurrent.CopyOnWriteArrayList;\nimport java.util.concurrent.Executors;")
if "import java.util.concurrent.atomic.AtomicBoolean;" not in t:
    t = t.replace("import java.util.concurrent.TimeUnit;", "import java.util.concurrent.TimeUnit;\nimport java.util.concurrent.atomic.AtomicBoolean;")

fields_old = """    private volatile boolean accessAuthorized = false;\n    private final NexusDeviceIdentity deviceIdentity;"""
fields_new = """    private volatile boolean accessAuthorized = false;\n    private volatile boolean deviceProofReady = false;\n    private volatile long lastDeviceProofAttemptAt = 0L;\n    private volatile String deviceProofBlockedReason = "";\n    private volatile String pendingUserConfigJson = "";\n    private final AtomicBoolean userConfigInFlight = new AtomicBoolean(false);\n    private final AtomicBoolean pollInFlight = new AtomicBoolean(false);\n    private final NexusDeviceIdentity deviceIdentity;\n    private final NexusRequestSigner requestSigner;\n    private final AtomicBoolean deviceProofEnrollmentInFlight = new AtomicBoolean(false);\n    private final CopyOnWriteArrayList<String> deviceProofCallbacks = new CopyOnWriteArrayList<>();"""
if fields_old not in t and fields_new not in t:
    raise SystemExit("Campos esperados do CloudClient não encontrados")
t = t.replace(fields_old, fields_new, 1)

ctor_old = """        this.deviceIdentity = new NexusDeviceIdentity(webView.getContext());\n        this.http = new OkHttpClient.Builder()\n                .connectTimeout(12, TimeUnit.SECONDS)"""
ctor_new = """        this.deviceIdentity = new NexusDeviceIdentity(webView.getContext());\n        this.requestSigner = new NexusRequestSigner(deviceIdentity);\n        this.http = new OkHttpClient.Builder()\n                .addInterceptor(requestSigner)\n                .connectTimeout(12, TimeUnit.SECONDS)"""
if ctor_old not in t and ctor_new not in t:
    raise SystemExit("Construtor esperado do CloudClient não encontrado")
t = t.replace(ctor_old, ctor_new, 1)

bind_pat = re.compile(r"\n    public void bindAccount\(String callbackName\) \{.*?\n    \}\n\n\n    public void prepareTrial", re.S)
bind_new = r'''
    public void bindAccount(String callbackName) {
        ensureDeviceProof(callbackName, true);
    }

    private void ensureDeviceProof(String callbackName, boolean force) {
        String cb = callbackName == null ? "" : callbackName.replaceAll("[^A-Za-z0-9_$]", "");
        if (!cb.isEmpty() && !deviceProofCallbacks.contains(cb)) deviceProofCallbacks.add(cb);

        String token = firebaseIdToken == null ? "" : firebaseIdToken.trim();
        if (token.isEmpty()) {
            finishDeviceProof(false, "{\"ok\":false,\"error\":\"firebase_token_required\"}");
            return;
        }
        if (deviceProofReady && requestSigner.isEnabled()) {
            finishDeviceProof(true, "{\"ok\":true,\"deviceProof\":true,\"keyId\":\"" + requestSigner.keyId() + "\"}");
            return;
        }

        if (!force && !deviceProofBlockedReason.isEmpty()) return;
        if (force) deviceProofBlockedReason = "";

        long now = System.currentTimeMillis();
        if (!force && now - lastDeviceProofAttemptAt < 60000L) return;
        if (!deviceProofEnrollmentInFlight.compareAndSet(false, true)) return;
        lastDeviceProofAttemptAt = now;
        final String tokenAtStart = token;

        try {
            JSONObject body = new JSONObject();
            body.put("deviceId", deviceIdentity.deviceId());
            body.put("publicKey", deviceIdentity.publicKeyBase64());
            Request challengeRequest = new Request.Builder()
                    .url(BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/device-proof/challenge")
                    .post(RequestBody.create(body.toString(), JSON))
                    .header("Authorization", "Bearer " + tokenAtStart)
                    .header("X-NEXUS-Key", cloudKey())
                    .header("Accept", "application/json")
                    .build();

            http.newCall(challengeRequest).enqueue(new Callback() {
                @Override public void onFailure(Call call, IOException e) {
                    finishDeviceProof(false, "{\"ok\":false,\"error\":\"network\"}");
                }

                @Override public void onResponse(Call call, Response response) throws IOException {
                    String raw;
                    int code;
                    try (Response r = response) {
                        code = r.code();
                        raw = r.body() != null ? r.body().string() : "{}";
                    }
                    if (code < 200 || code >= 300) {
                        finishDeviceProof(false, raw);
                        return;
                    }
                    try {
                        JSONObject challengeJson = new JSONObject(raw);
                        String challenge = challengeJson.optString("challenge", "");
                        long serverTime = challengeJson.optLong("serverTime", 0L);
                        if (challenge.isEmpty()) throw new IllegalStateException("empty_challenge");
                        requestSigner.setServerTime(serverTime);

                        JSONObject proof = new JSONObject();
                        proof.put("deviceId", deviceIdentity.deviceId());
                        proof.put("publicKey", deviceIdentity.publicKeyBase64());
                        proof.put("challenge", challenge);
                        proof.put("signature", deviceIdentity.sign(challenge));
                        Request activate = new Request.Builder()
                                .url(BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/device-proof/activate")
                                .post(RequestBody.create(proof.toString(), JSON))
                                .header("Authorization", "Bearer " + tokenAtStart)
                                .header("X-NEXUS-Key", cloudKey())
                                .header("Accept", "application/json")
                                .build();

                        http.newCall(activate).enqueue(new Callback() {
                            @Override public void onFailure(Call call2, IOException e2) {
                                finishDeviceProof(false, "{\"ok\":false,\"error\":\"network\"}");
                            }

                            @Override public void onResponse(Call call2, Response response2) throws IOException {
                                String out;
                                int code2;
                                try (Response r2 = response2) {
                                    code2 = r2.code();
                                    out = r2.body() != null ? r2.body().string() : "{}";
                                }
                                if (code2 < 200 || code2 >= 300) {
                                    finishDeviceProof(false, out);
                                    return;
                                }
                                try {
                                    JSONObject activated = new JSONObject(out);
                                    String keyId = activated.optString("keyId", "");
                                    long serverTime2 = activated.optLong("serverTime", serverTime);
                                    if (!tokenAtStart.equals(firebaseIdToken)) {
                                        finishDeviceProof(false, "{\"ok\":false,\"error\":\"auth_changed\"}");
                                        return;
                                    }
                                    requestSigner.activate(keyId, serverTime2);
                                    if (!requestSigner.isEnabled()) throw new IllegalStateException("invalid_key_id");
                                    deviceProofReady = true;
                                    finishDeviceProof(true, out);
                                } catch (Exception e) {
                                    finishDeviceProof(false, "{\"ok\":false,\"error\":\"device_proof_activate_failed\"}");
                                }
                            }
                        });
                    } catch (Exception e) {
                        finishDeviceProof(false, "{\"ok\":false,\"error\":\"device_proof_failed\"}");
                    }
                }
            });
        } catch (Exception e) {
            finishDeviceProof(false, "{\"ok\":false,\"error\":\"device_init_failed\"}");
        }
    }

    private void finishDeviceProof(boolean ok, String json) {
        String out = json == null || json.trim().isEmpty() ? (ok ? "{\"ok\":true}" : "{\"ok\":false}") : json;
        if (!ok) {
            deviceProofReady = false;
            requestSigner.disable();
            lastDeviceProofAttemptAt = System.currentTimeMillis();
            String reason = deviceProofErrorCode(out);
            if (isTerminalDeviceProofError(reason)) {
                deviceProofBlockedReason = reason;
                emitStatus(true, null, false, 403, deviceProofMessage(reason));
            }
        } else {
            deviceProofBlockedReason = "";
            lastDeviceProofAttemptAt = 0L;
        }
        deviceProofEnrollmentInFlight.set(false);
        for (String callback : deviceProofCallbacks) emitDevice(callback, out);
        deviceProofCallbacks.clear();
        if (ok) {
            flushPendingUserConfig();
            if (running && accessAuthorized && !firebaseIdToken.isEmpty()) requestNow();
        }
    }

    private static String deviceProofErrorCode(String json) {
        try { return new JSONObject(json == null ? "{}" : json).optString("error", ""); }
        catch (Exception ignored) { return ""; }
    }

    private static boolean isTerminalDeviceProofError(String reason) {
        return "device_key_changed".equals(reason)
                || "device_revoked".equals(reason)
                || "secondary_account_not_allowed".equals(reason)
                || "account_device_limit_reached".equals(reason);
    }

    private static String deviceProofMessage(String reason) {
        if ("device_key_changed".equals(reason)) return "Chave deste aparelho mudou • reativação pelo administrador necessária";
        if ("device_revoked".equals(reason)) return "Este aparelho foi revogado pelo administrador";
        if ("secondary_account_not_allowed".equals(reason)) return "Este aparelho já está vinculado a outra conta";
        if ("account_device_limit_reached".equals(reason)) return "Limite de aparelhos da conta atingido";
        return "Falha ao validar segurança deste aparelho";
    }

    private void invalidateDeviceProof() {
        deviceProofReady = false;
        deviceProofBlockedReason = "";
        requestSigner.disable();
    }


    public void prepareTrial'''
t, count = bind_pat.subn(bind_new, t, count=1)
if count != 1:
    raise SystemExit("Método bindAccount esperado não encontrado")

set_token_pat = re.compile(r"    public void setFirebaseIdToken\(String token\) \{.*?\n    \}\n\n    public synchronized void setAccessAuthorized", re.S)
set_token_new = '''    public void setFirebaseIdToken(String token) {
        String next = token == null ? "" : token.trim();
        boolean changed = !next.equals(firebaseIdToken);
        firebaseIdToken = next;
        if (firebaseIdToken.isEmpty()) {
            invalidateDeviceProof();
            pause();
            return;
        }
        if (changed) invalidateDeviceProof();
        ensureDeviceProof(null, false);
        if (accessAuthorized) start();
    }

    public synchronized void setAccessAuthorized'''
t, count = set_token_pat.subn(set_token_new, t, count=1)
if count != 1:
    raise SystemExit("setFirebaseIdToken esperado não encontrado")


lifecycle_pat = re.compile(
    r"    public synchronized void setAccessAuthorized\(boolean authorized\) \{.*?"
    r"\n    \}\n\n"
    r"    public synchronized void start\(\) \{.*?"
    r"\n    \}\n\n"
    r"    public synchronized void pause\(\) \{.*?"
    r"\n    \}",
    re.S,
)
lifecycle_new = '''    public synchronized void setAccessAuthorized(boolean authorized) {
        accessAuthorized = authorized;
        if (!authorized) {
            pause();
            return;
        }
        if (!firebaseIdToken.isEmpty()) start();
    }

    public synchronized void start() {
        if (firebaseIdToken.isEmpty() || !accessAuthorized) return;
        if (running && scheduler != null && !scheduler.isShutdown() && !scheduler.isTerminated()) return;
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        running = true;
        scheduler = Executors.newSingleThreadScheduledExecutor();
        scheduler.scheduleWithFixedDelay(this::pollScheduledSafe, 0, 1, TimeUnit.SECONDS);
    }

    public synchronized void pause() {
        running = false;
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
    }'''
t, count = lifecycle_pat.subn(lifecycle_new, t, count=1)
if count != 1:
    raise SystemExit("Bloco de ciclo de vida do CloudClient não encontrado")

auth_pat = re.compile(r"    private Request\.Builder authorized\(Request\.Builder builder\) \{.*?\n    \}\n", re.S)
auth_new = '''    private Request.Builder authorized(Request.Builder builder) {
        String key = cloudKey();
        if (!key.isEmpty()) builder.header("X-NEXUS-Key", key);
        if (!firebaseIdToken.isEmpty()) builder.header("Authorization", "Bearer " + firebaseIdToken);
        return builder
                .header("Accept", "application/json")
                .header("Cache-Control", "no-cache");
    }
'''
t, count = auth_pat.subn(auth_new, t, count=1)
if count != 1:
    raise SystemExit("authorized esperado não encontrado")

snapshot_pat = re.compile(r"    private Request snapshotRequest\(boolean queryKeyFallback\) throws Exception \{.*?\n    \}\n\n    private void pollSafe\(\) \{.*?\n    \}\n\n    private boolean consumeSnapshot", re.S)
snapshot_new = '''    private Request snapshotRequest(boolean ignoredFallback) throws Exception {
        String url = BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/user-snapshot?t=" + System.currentTimeMillis();
        return authorized(new Request.Builder().url(url).get())
                .header("Authorization", "Bearer " + firebaseIdToken)
                .build();
    }

    private void pollScheduledSafe() {
        if (!pollInFlight.compareAndSet(false, true)) return;
        try {
            pollSafe();
        } catch (RuntimeException ignored) {
            // Mantém o loop vivo sem criar uma segunda sincronização concorrente.
        } finally {
            pollInFlight.set(false);
        }
    }

    private void pollSafe() {
        if (!running || !accessAuthorized || firebaseIdToken.isEmpty()) return;
        if (!deviceProofReady || !requestSigner.isEnabled()) {
            ensureDeviceProof(null, false);
            return;
        }

        int httpCode = 0;
        try {
            Request request = snapshotRequest(false);
            try (Response response = http.newCall(request).execute()) {
                if (!running) return;
                httpCode = response.code();
                String proofError = response.header("X-NEXUS-Device-Proof", "");
                if (response.isSuccessful()) {
                    if (consumeSnapshot(response)) return;
                    probeHealth("Cloud respondeu, mas o snapshot veio inválido", 200);
                    return;
                }
                if (!proofError.isEmpty()) {
                    invalidateDeviceProof();
                    ensureDeviceProof(null, true);
                    emitStatus(true, null, false, httpCode, "Revalidando segurança deste aparelho");
                    return;
                }
            }
            probeHealth("NEXUS Cloud online • falha ao sincronizar dados", httpCode);
        } catch (Exception e) {
            probeHealth("Verificando NEXUS Cloud…", httpCode);
        }
    }

    private boolean consumeSnapshot'''
t, count = snapshot_pat.subn(snapshot_new, t, count=1)
if count != 1:
    raise SystemExit("snapshotRequest/pollSafe esperados não encontrados")

t = t.replace('BuildConfig.NEXUS_CLOUD_URL + "/api/history/clear"', 'BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/history/clear"')
t = t.replace('BuildConfig.NEXUS_CLOUD_URL + "/api/user-config"', 'BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/config"')
t = t.replace('BuildConfig.NEXUS_CLOUD_URL + "/api/config"', 'BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/config"')
t = t.replace('BuildConfig.NEXUS_CLOUD_URL + "/api/history?limit=500&offset="', 'BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/history?limit=500&offset="')
t = t.replace('BuildConfig.NEXUS_CLOUD_URL + "/api/history?offset="', 'BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/history?offset="')

t = t.replace(
'''                    .header("Accept", "application/json")
                    .header("Cache-Control", "no-cache");

            if (!queryKeyFallback && !key.isEmpty()) {''',
'''                    .header("Accept", "application/json")
                    .header("Cache-Control", "no-cache");
            if (!firebaseIdToken.isEmpty()) builder.header("Authorization", "Bearer " + firebaseIdToken);

            if (!queryKeyFallback && !key.isEmpty()) {''')

t = t.replace(
'''            } else if (!key.isEmpty()) {
                builder.header("X-NEXUS-Key", key);
            }
            http.newCall(builder.build()).enqueue(new Callback() {''',
'''            } else if (!key.isEmpty()) {
                builder.header("X-NEXUS-Key", key);
            }
            if (!firebaseIdToken.isEmpty()) builder.header("Authorization", "Bearer " + firebaseIdToken);
            http.newCall(builder.build()).enqueue(new Callback() {''')

t = t.replace('if (queryKeyFallback && !key.isEmpty()) {\n                url += "?key=" + URLEncoder.encode(key, StandardCharsets.UTF_8.name());\n            }', 'if (queryKeyFallback) queryKeyFallback = false;')
t = t.replace('if (queryKeyFallback && !key.isEmpty()) {\n                url += "&key=" + URLEncoder.encode(key, StandardCharsets.UTF_8.name());\n                builder = new Request.Builder().url(url).get().header("Accept", "application/json").header("Cache-Control", "no-cache");\n            } else if (!key.isEmpty()) {', 'if (!key.isEmpty()) {')

t = t.replace(
"""                    // Mesmo fallback já usado pelo snapshot: alguns proxies podem
                    // remover o header X-NEXUS-Key. Se isso acontecer, repete o POST
                    // passando a chave em ?key=, formato aceito pelo NEXUS Cloud.
                    if (!queryKeyFallback && (code == 401 || code == 403) && !cloudKey().isEmpty()) {
                        postClearHistory(jsonBody, true);
                        return;
                    }

""", "")
t = t.replace(
"""                    if (!queryKeyFallback && (code == 401 || code == 403) && !cloudKey().isEmpty()) {
                        postConfig(jsonBody, true);
                        return;
                    }

""", "")
t = t.replace(
"""                    if (!queryKeyFallback && (code == 401 || code == 403) && !cloudKey().isEmpty()) {
                        requestHistoryPageInternal(offset, limit, timeframe, recovery, market, date, true); return;
                    }
""", "")

t = t.replace(
'''    public void requestNow() {
        if (running && accessAuthorized && !firebaseIdToken.isEmpty()) pollSafe();
    }''',
'''    public void requestNow() {
        if (firebaseIdToken.isEmpty() || !accessAuthorized) return;
        if (!running || scheduler == null || scheduler.isShutdown() || scheduler.isTerminated()) {
            start();
            return;
        }
        if (!deviceProofReady || !requestSigner.isEnabled()) {
            ensureDeviceProof(null, false);
            return;
        }
        if (pollInFlight.compareAndSet(false, true)) {
            try { pollSafe(); }
            finally { pollInFlight.set(false); }
        }
    }''')

post_user_config_pat = re.compile(r"    private void postUserConfig\(String jsonBody\) \{.*?\n    \}\n\n    private void postConfig", re.S)
post_user_config_new = '''    private void postUserConfig(String jsonBody) {
        pendingUserConfigJson = jsonBody == null ? "" : jsonBody;
        flushPendingUserConfig();
    }

    private void flushPendingUserConfig() {
        final String jsonBody = pendingUserConfigJson;
        if (jsonBody == null || jsonBody.isEmpty() || firebaseIdToken.isEmpty()) return;
        if (!deviceProofReady || !requestSigner.isEnabled()) {
            ensureDeviceProof(null, false);
            return;
        }
        if (!userConfigInFlight.compareAndSet(false, true)) return;

        try {
            RequestBody body = RequestBody.create(jsonBody, JSON);
            Request request = authorized(new Request.Builder()
                    .url(BuildConfig.NEXUS_CLOUD_URL + "/mobile-api/config")
                    .post(body))
                    .header("Authorization", "Bearer " + firebaseIdToken)
                    .build();

            http.newCall(request).enqueue(new Callback() {
                @Override public void onFailure(Call call, IOException e) {
                    userConfigInFlight.set(false);
                    emitStatus(false, null, false, 0, "Falha ao salvar preferências");
                }

                @Override public void onResponse(Call call, Response response) throws IOException {
                    int code;
                    String proofError;
                    String raw;
                    try (Response r = response) {
                        code = r.code();
                        proofError = r.header("X-NEXUS-Device-Proof", "");
                        raw = r.body() != null ? r.body().string() : "{}";
                    }
                    userConfigInFlight.set(false);

                    if (code >= 200 && code < 300) {
                        if (jsonBody.equals(pendingUserConfigJson)) pendingUserConfigJson = "";
                        if (!pendingUserConfigJson.isEmpty()) flushPendingUserConfig();
                        requestNow();
                        return;
                    }

                    String reason = deviceProofErrorCode(raw);
                    if (!proofError.isEmpty() || "device_proof_required".equals(reason)
                            || "device_proof_invalid".equals(reason)
                            || "device_proof_expired".equals(reason)
                            || "device_proof_replay".equals(reason)) {
                        invalidateDeviceProof();
                        ensureDeviceProof(null, true);
                        emitStatus(true, null, false, code, "Revalidando segurança deste aparelho");
                        return;
                    }

                    emitStatus(true, null, false, code, "Cloud online • preferência recusada");
                }
            });
        } catch (Exception e) {
            userConfigInFlight.set(false);
            emitStatus(false, null, false, 0, "Falha ao salvar preferências");
        }
    }

    private void postConfig'''
t, count = post_user_config_pat.subn(post_user_config_new, t, count=1)
if count != 1:
    raise SystemExit("postUserConfig esperado não encontrado")

checks = {
    "signer_interceptor": ".addInterceptor(requestSigner)" in t,
    "proof_enrollment": "/mobile-api/device-proof/challenge" in t and "/mobile-api/device-proof/activate" in t,
    "snapshot_consumer_preserved": "private boolean consumeSnapshot" in t,
    "secure_snapshot": "/mobile-api/user-snapshot" in t and 'BuildConfig.NEXUS_CLOUD_URL + "/api/snapshot' not in t,
    "secure_history": "/mobile-api/history?" in t,
    "secure_config": "/mobile-api/config" in t,
    "config_waits_for_device_proof": "pendingUserConfigJson" in t and "flushPendingUserConfig" in t,
    "polling_self_heals": "pollScheduledSafe" in t and "scheduler.isShutdown()" in t and "if (accessAuthorized) start();" in t,
    "no_global_fallback": "A autenticação individual nunca pode interromper" not in t,
}
if not all(checks.values()):
    raise SystemExit(f"Patch CloudClient incompleto: {checks}")

cloud.write_text(t, encoding="utf-8")
print("CloudClient device proof patch:", checks)
