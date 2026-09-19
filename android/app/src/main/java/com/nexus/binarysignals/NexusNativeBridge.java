package com.nexus.binarysignals;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import com.google.firebase.messaging.FirebaseMessaging;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Native capabilities only. All application data remains owned by the web app. */
final class NexusNativeBridge implements WebViewCompat.WebMessageListener {
    private final MainActivity activity;
    private final NexusDeviceIdentity identity;
    private final NexusUpdateManager updates;
    private final SharedPreferences prefs;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private boolean authenticated;
    private boolean authorized;
    private boolean subscribed;
    private volatile boolean closed;

    NexusNativeBridge(MainActivity activity, NexusUpdateManager updates) {
        this.activity = activity;
        this.updates = updates;
        this.identity = new NexusDeviceIdentity(activity);
        this.prefs = activity.getSharedPreferences("nexus_fcm", Context.MODE_PRIVATE);
        prefs.edit().putBoolean("authenticated", false).apply();
        FirebaseMessaging.getInstance().unsubscribeFromTopic("nexus-signals");
        FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token -> prefs.edit().putString("token", token).apply());
    }

    @Override public void onPostMessage(WebView view, WebMessageCompat message, Uri origin,
            boolean isMainFrame, JavaScriptReplyProxy reply) {
        if (!isMainFrame || !MainActivity.isOfficial(origin) || closed) return;
        String raw = message.getData();
        if (raw == null || raw.length() > 16384) return;
        worker.execute(() -> {
            long id = 0;
            JSONObject result = new JSONObject();
            try {
                JSONObject request = new JSONObject(raw);
                id = request.getLong("id");
                JSONObject args = request.optJSONObject("args");
                if (args == null) args = new JSONObject();
                Object value = execute(request.getString("method"), args);
                result.put("id", id).put("ok", true).put("value", value);
            } catch (Exception error) {
                try { result.put("id", id).put("ok", false).put("error", "native_operation_failed"); } catch (Exception ignored) {}
            }
            String output = result.toString();
            activity.runOnUiThread(() -> { if (!closed && !activity.isDestroyed()) reply.postMessage(output); });
        });
    }

    private Object execute(String method, JSONObject args) throws Exception {
        switch (method) {
            case "identity":
                return new JSONObject().put("deviceId", identity.deviceId()).put("publicKey", identity.publicKeyBase64());
            case "sign":
                String challenge = args.getString("challenge");
                if (!challenge.matches("[A-Za-z0-9_+/=-]{16,512}")) throw new IllegalArgumentException("challenge");
                return identity.sign(challenge);
            case "auth":
                authenticated = args.optBoolean("authenticated");
                if (!authenticated) authorized = false;
                syncSubscription();
                return true;
            case "authorized":
                authorized = args.optBoolean("authorized");
                syncSubscription();
                return true;
            case "preferences":
                String timeframe = args.optString("timeframe", "M1");
                String recovery = args.optString("recovery", "NONE");
                String market = args.optString("marketMode", "REGULAR");
                if (!timeframe.matches("M1|M5") || !recovery.matches("NONE|G1|G2") || !market.matches("REGULAR|OTC"))
                    throw new IllegalArgumentException("preferences");
                boolean enabled = args.optBoolean("enabled", true);
                prefs.edit().putBoolean("push_enabled", enabled)
                        .putString("selected_timeframe", timeframe).putString("selected_recovery", recovery)
                        .putString("selected_market_mode", market).apply();
                syncSubscription();
                if (enabled && args.optBoolean("requestPermission")) activity.runOnUiThread(activity::requestNotificationPermission);
                return true;
            case "notify":
                notifySignal(args.optString("title"), args.optString("body"));
                return true;
            case "checkUpdate":
                updates.checkNow();
                return true;
            default: throw new IllegalArgumentException("unsupported_method");
        }
    }
    private void syncSubscription() {
        boolean allowed = authenticated && authorized;
        prefs.edit().putBoolean("authenticated", allowed).apply();
        boolean enabled = allowed && prefs.getBoolean("push_enabled", true);
        if (enabled != subscribed) {
            if (enabled) FirebaseMessaging.getInstance().subscribeToTopic("nexus-signals");
            else FirebaseMessaging.getInstance().unsubscribeFromTopic("nexus-signals");
            subscribed = enabled;
        }
        if (!enabled) {
            NotificationManager manager = (NotificationManager) activity.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.cancelAll();
        }
    }
    private void notifySignal(String title, String body) {
        if (!authenticated || !authorized || !prefs.getBoolean("push_enabled", true)) return;
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        Intent intent = new Intent(activity, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(activity, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new Notification.Builder(activity, NexusFirebaseMessagingService.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_nexus).setColor(0xFF0B8CFF).setContentTitle(title)
                .setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body))
                .setAutoCancel(true).setContentIntent(tap).build();
        ((NotificationManager) activity.getSystemService(Context.NOTIFICATION_SERVICE))
                .notify((int) (System.currentTimeMillis() % Integer.MAX_VALUE), notification);
    }
    void close() { closed = true; worker.shutdown(); }
}
