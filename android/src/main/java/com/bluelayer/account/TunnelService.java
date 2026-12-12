package com.bluelayer.account;

import android.app.*;
import android.content.*;
import android.os.*;

/** A platform VPN unbind can race process death on Android 7. Keep the started session independent. */
public final class TunnelService extends Service {
  private static final String CHANNEL = "vpn";
  private static final int NOTIFICATION_ID = 31;
  private final Handler main = new Handler(Looper.getMainLooper());
  private NotificationManager notifications;
  private Notification.Builder notification;
  private Engine engine;
  private String lastText, pendingText;
  private volatile int latestStart;
  private boolean foreground, bound, restoring;
  private volatile VpnEndpoint endpoint;

  @Override public IBinder onBind(Intent intent) { return null; }

  @Override
  public void onCreate() {
    super.onCreate();
    engine = Engine.get(this);
    notifications = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    if (Build.VERSION.SDK_INT >= 26) {
      notifications.createNotificationChannel(
          new NotificationChannel(CHANNEL, "VPN 连接", NotificationManager.IMPORTANCE_LOW));
      notification = new Notification.Builder(this, CHANNEL);
    } else notification = new Notification.Builder(this);
    if (Build.VERSION.SDK_INT >= 31)
      notification.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
    PendingIntent open = PendingIntent.getActivity(this, 1,
        new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE);
    PendingIntent stop = PendingIntent.getService(this, 2,
        new Intent(this, TunnelService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
    notification.setSmallIcon(android.R.drawable.stat_sys_upload_done)
        .setContentTitle("Bluelayer 加速器")
        .setCategory(Notification.CATEGORY_SERVICE)
        .setPriority(Notification.PRIORITY_LOW)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .setContentIntent(open)
        .addAction(android.R.drawable.ic_menu_close_clear_cancel, "断开", stop);
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int id) {
    latestStart = id;
    if (intent != null && "stop".equals(intent.getAction())) {
      engine.disconnect();
      finishTunnel(id);
      return START_NOT_STICKY;
    }
    restoring = intent == null;
    pendingText = restoring ? "正在恢复 VPN 连接…" : "正在连接 VPN…";
    if (!foreground) {
      lastText = pendingText;
      startForeground(NOTIFICATION_ID, notification.setContentText(lastText).build());
      foreground = true;
      main.post(refresh);
    }
    if (endpoint != null) engine.attach(this, id, restoring);
    else if (!bound) {
      Intent bind = new Intent(this, VpnEndpoint.class).setAction(VpnEndpoint.BIND_LOCAL);
      bound = bindService(bind, connection, BIND_AUTO_CREATE);
      if (!bound) {
        engine.disconnect();
        finishTunnel(id);
        return START_NOT_STICKY;
      }
    }
    return START_STICKY;
  }

  private final Runnable refresh = new Runnable() {
    @Override public void run() {
      if (!foreground) return;
      String text = pendingText;
      if (engine.service == TunnelService.this && "connected".equals(engine.stage)) {
        Engine.Rates rates = engine.currentRates();
        text = rates == null ? "↑ 上行 — KB/S    ↓ 下行 — KB/S" :
            String.format(java.util.Locale.ROOT, "↑ 上行 %.1f KB/S    ↓ 下行 %.1f KB/S",
                rates.up / 1024.0, rates.down / 1024.0);
      }
      // A grant can arrive after the connection settles at zero. Publish even an unchanged
      // rate on that first permitted tick.
      if (Build.VERSION.SDK_INT >= 33
          && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
              != android.content.pm.PackageManager.PERMISSION_GRANTED) {
        lastText = null;
      } else if (!text.equals(lastText)) {
        notifications.notify(NOTIFICATION_ID, notification.setContentText(text).build());
        lastText = text;
      }
      main.postDelayed(this, 1000);
    }
  };

  boolean isCurrentStart(int id) {
    return latestStart == id;
  }

  private final ServiceConnection connection = new ServiceConnection() {
    @Override public void onServiceConnected(ComponentName name, IBinder binder) {
      if (!foreground) return;
      endpoint = ((VpnEndpoint.LocalBinder) binder).endpoint();
      engine.attach(TunnelService.this, latestStart, restoring);
    }

    @Override public void onServiceDisconnected(ComponentName name) {
      endpoint = null;
    }
  };

  private VpnEndpoint requireEndpoint() throws java.io.IOException {
    VpnEndpoint current = endpoint;
    if (current == null) throw new java.io.IOException("VPN 服务尚未就绪");
    return current;
  }

  String protectionSocket() throws java.io.IOException {
    return requireEndpoint().protectionSocket();
  }

  void stopProtecting() {
    VpnEndpoint current = endpoint;
    if (current != null) current.stopProtecting();
  }

  ParcelFileDescriptor establishTunnel() throws Exception {
    return requireEndpoint().establishTunnel();
  }

  void finishTunnel(int id) {
    if (!isCurrentStart(id)) return;
    foreground = false;
    main.removeCallbacks(refresh);
    stopForeground(STOP_FOREGROUND_REMOVE);
    stopSelfResult(id);
  }

  @Override
  public void onDestroy() {
    latestStart = 0;
    foreground = false;
    main.removeCallbacks(refresh);
    stopProtecting();
    if (bound) unbindService(connection);
    bound = false;
    endpoint = null;
    engine.serviceLost(this);
    super.onDestroy();
  }
}
