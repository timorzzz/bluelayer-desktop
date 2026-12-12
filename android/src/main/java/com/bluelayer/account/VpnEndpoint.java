package com.bluelayer.account;

import android.content.Intent;
import android.os.*;
import android.net.VpnService;

/** Owns Android's system VPN binding and TUN. The started foreground session owns its lifetime. */
public final class VpnEndpoint extends VpnService {
  static final String BIND_LOCAL = "com.bluelayer.account.BIND_TUNNEL";

  final class LocalBinder extends Binder {
    VpnEndpoint endpoint() { return VpnEndpoint.this; }
  }

  @Override public IBinder onBind(Intent intent) {
    if (intent != null && BIND_LOCAL.equals(intent.getAction())) return new LocalBinder();
    return super.onBind(intent);
  }

  private SocketProtector protector;

  synchronized String protectionSocket() throws java.io.IOException {
    if (protector == null) protector = new SocketProtector(this);
    return protector.name;
  }

  synchronized void stopProtecting() {
    if (protector != null) protector.close();
    protector = null;
  }

  ParcelFileDescriptor establishTunnel() throws Exception {
    Builder b =
        new Builder()
            .setSession("Bluelayer Mihomo")
            .setMtu(1500)
            .addAddress("172.19.0.1", 30)
            .addAddress("fdfe:dcba:9876::1", 126)
            .addRoute("0.0.0.0", 0)
            .addRoute("::", 0)
            .addDnsServer("172.19.0.2");
    // The core and panel live under this UID. Their upstream connections must use the physical
    // network.
    b.addDisallowedApplication(getPackageName());
    if (Build.VERSION.SDK_INT >= 29) b.setMetered(false);
    return b.establish();
  }

  @Override public void onRevoke() {
    Engine.get(this).disconnect();
    stopService(new Intent(this, TunnelService.class));
    super.onRevoke();
  }

  @Override public void onDestroy() {
    stopProtecting();
    super.onDestroy();
  }
}
