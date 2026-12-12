#!/usr/bin/env bash
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
cc="${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to Android NDK r27d}/toolchains/llvm/prebuilt/${NDK_HOST_TAG:-linux-x86_64}/bin/clang"
for spec in 'armeabi-v7a armv7a-linux-androideabi' 'arm64-v8a aarch64-linux-android' 'x86 i686-linux-android' 'x86_64 x86_64-linux-android'; do
  read -r abi target <<< "$spec"
  mkdir -p "$root/src/main/jniLibs/$abi"
  "$cc" --target="${target}24" -shared -fPIC -O2 -Wl,-z,max-page-size=16384 -Wl,-soname,liblaunch.so "$root/src/main/cpp/launch.c" -o "$root/src/main/jniLibs/$abi/liblaunch.so"
done
