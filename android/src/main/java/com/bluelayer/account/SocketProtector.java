package com.bluelayer.account;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.net.VpnService;
import android.os.ParcelFileDescriptor;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.Closeable;
import java.io.FileDescriptor;
import java.io.IOException;
import java.util.UUID;

/** The native dialer hands the VPN service each outbound socket before connect or bind. */
final class SocketProtector implements Closeable {
  final String name = "bluelayer." + UUID.randomUUID();
  private final LocalServerSocket server;
  private final VpnService service;
  private volatile boolean closed;
  private final ConnectivityManager networks;
  private volatile Network underlying;
  private boolean registered;
  volatile int protectedCount;
  volatile int boundCount;
  private final ConnectivityManager.NetworkCallback changes = new ConnectivityManager.NetworkCallback() {
    @Override public void onAvailable(Network n) { updateUnderlying(); }
    @Override public void onLost(Network n) { updateUnderlying(); }
    @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) { updateUnderlying(); }
  };

  private synchronized void updateUnderlying() {
    if (closed) return;
    try {
      Network next = CoreProfile.preferredPhysicalNetwork(networks);
      if (java.util.Objects.equals(underlying, next)) return;
      underlying = service.setUnderlyingNetworks(next == null ? null : new Network[]{next}) ? next : null;
    } catch (RuntimeException unavailable) {
      underlying = null;
    }
  }

  SocketProtector(VpnService service) throws IOException {
    this.service = service;
    server = new LocalServerSocket(name);
    networks = (ConnectivityManager) service.getSystemService(Context.CONNECTIVITY_SERVICE);
    try {
      NetworkRequest watch = new NetworkRequest.Builder()
          .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
          .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build();
      networks.registerNetworkCallback(watch, changes);
      registered = true;
      updateUnderlying();
    } catch (RuntimeException unsupported) {
      // Some embedded builds only implement protect(). Let Android track the default underlay.
      underlying = null;
    }
    Thread thread = new Thread(this::serve, "bluelayer-vpn-protect");
    thread.setDaemon(true);
    thread.start();
  }

  private void serve() {
    while (!closed) {
      try (LocalSocket peer = server.accept()) {
        if (closed || peer.getPeerCredentials().getUid() != android.os.Process.myUid()) continue;
        peer.setSoTimeout(2500);
        int command = peer.getInputStream().read();
        FileDescriptor[] fds = peer.getAncillaryFileDescriptors();
        boolean ok = false;
        if (fds != null) {
          try {
            if (command == 1 && fds.length == 1) {
              try (ParcelFileDescriptor copy = ParcelFileDescriptor.dup(fds[0])) {
                Network physical = underlying;
                if (physical != null) {
                  try {
                    physical.bindSocket(fds[0]);
                    boundCount++;
                  } catch (IOException | RuntimeException changed) {
                    // Android can switch networks between notification and connect.
                  }
                }
                ok = service.protect(copy.getFd());
              }
            }
          } finally {
            for (FileDescriptor fd : fds) {
              try { Os.close(fd); } catch (ErrnoException ignored) {}
            }
          }
        }
        if (ok) protectedCount++;
        peer.getOutputStream().write(ok ? 1 : 0);
      } catch (IOException ignored) {
        // A cancelled dial or a closed listener ends that individual request.
      }
    }
  }

  @Override public synchronized void close() {
    if (closed) return;
    closed = true;
    if (registered) {
      try { networks.unregisterNetworkCallback(changes); } catch (RuntimeException ignored) {}
    }
    // shutdown also wakes accept on older kernels, even when there are pending clients.
    try { Os.shutdown(server.getFileDescriptor(), OsConstants.SHUT_RDWR); } catch (ErrnoException ignored) {}
    try { server.close(); } catch (IOException ignored) {}
  }
}
