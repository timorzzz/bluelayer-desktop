package com.bluelayer.account;

final class CoreProcess {
  static {
    System.loadLibrary("launch");
  }

  static native int spawn(String executable, String directory, String config, int tun, String protectSocket);

  static native int reap(int pid, boolean wait);

  static native void terminate(int pid);
}
