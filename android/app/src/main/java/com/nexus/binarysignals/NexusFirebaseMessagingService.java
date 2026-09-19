package com.nexus.binarysignals;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.annotation.NonNull;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

public class NexusFirebaseMessagingService extends FirebaseMessagingService {
    public static final String CHANNEL_ID = "nexus_signals";

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        getSharedPreferences("nexus_fcm", MODE_PRIVATE)
                .edit()
                .putString("token", token)
                .apply();
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        super.onMessageReceived(message);

        boolean enabled = getSharedPreferences("nexus_fcm", MODE_PRIVATE)
                .getBoolean("push_enabled", true);
        boolean authenticated = getSharedPreferences("nexus_fcm", MODE_PRIVATE)
                .getBoolean("authenticated", false);
        if (!enabled || !authenticated) return;

        String title = "NEXUS • SINAL";
        String body = "Nova oportunidade detectada";

        if (message.getNotification() != null) {
            if (message.getNotification().getTitle() != null && !message.getNotification().getTitle().trim().isEmpty()) {
                title = message.getNotification().getTitle();
            }
            if (message.getNotification().getBody() != null && !message.getNotification().getBody().trim().isEmpty()) {
                body = message.getNotification().getBody();
            }
        }

        Map<String, String> data = message.getData();

        String selectedTf = getSharedPreferences("nexus_fcm", MODE_PRIVATE)
                .getString("selected_timeframe", "M1");
        String selectedRecovery = getSharedPreferences("nexus_fcm", MODE_PRIVATE)
                .getString("selected_recovery", "NONE");
        String selectedMarket = getSharedPreferences("nexus_fcm", MODE_PRIVATE)
                .getString("selected_market_mode", "REGULAR");

        String msgTf = data.get("timeframe");
        String kind = data.get("kind");
        String asset = data.get("asset");

        if (msgTf != null && !msgTf.equalsIgnoreCase(selectedTf)) return;
        boolean otcAsset = asset != null && asset.toUpperCase().endsWith("-OTC");
        if ("REGULAR".equalsIgnoreCase(selectedMarket) && otcAsset) return;
        if ("OTC".equalsIgnoreCase(selectedMarket) && !otcAsset) return;

        String k = kind == null ? "ENTRY" : kind.toUpperCase();
        if ("NONE".equalsIgnoreCase(selectedRecovery) && ("G1".equals(k) || "G2".equals(k))) return;
        if ("G1".equalsIgnoreCase(selectedRecovery) && "G2".equals(k)) return;
        if (data.containsKey("title") && data.get("title") != null && !data.get("title").trim().isEmpty()) {
            title = data.get("title");
        }
        if (data.containsKey("body") && data.get("body") != null && !data.get("body").trim().isEmpty()) {
            body = data.get("body");
        }

        showNotification(title, body);
    }

    private void showNotification(String title, String body) {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }

        createChannel(this);

        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        builder.setSmallIcon(R.drawable.ic_stat_nexus)
                .setColor(0xFF0B8CFF)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setPriority(Notification.PRIORITY_HIGH);

        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        manager.notify((int) (System.currentTimeMillis() % Integer.MAX_VALUE), builder.build());
    }

    public static void createChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Sinais NEXUS",
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Sinais e atualizações do NEXUS Binary");
            channel.enableVibration(true);
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            manager.createNotificationChannel(channel);
        }
    }
}
