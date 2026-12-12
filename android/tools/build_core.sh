#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tar -xzf "$root/upstream/mihomo-v1.19.34-source.tar.gz" -C "$work" --strip-components=1
cd "$work"
patch -s -p1 < "$root/tools/patches/android-vpn-fd.patch"
patch -s -p1 < "$root/tools/patches/android-tv-network.patch"
install -m644 "$root/tools/mihomo-android/"*.go "$work/hub/route/"
ndk_bin="${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to Android NDK r27d}/toolchains/llvm/prebuilt/${NDK_HOST_TAG:-linux-x86_64}/bin"
for spec in 'x86_64 amd64 x86_64-linux-android' 'x86 386 i686-linux-android' 'arm64-v8a arm64 aarch64-linux-android' 'armeabi-v7a arm armv7a-linux-androideabi'; do
  read -r abi arch triple <<< "$spec"
  if [[ $# -gt 0 && " $* " != *" $abi "* ]]; then continue; fi
  shim="$work/cc-$arch"
  printf '#!/bin/sh\nexec "%s/clang" --target=%s24 "$@"\n' "$ndk_bin" "$triple" > "$shim"
  chmod +x "$shim"
  printf 'Building Mihomo for %s\n' "$abi"
  GOOS=android GOARCH="$arch" GOARM=7 CGO_ENABLED=1 CC="$shim" \
    go build -mod=readonly -trimpath -tags with_gvisor \
    -ldflags="-s -w -buildid= -extldflags=-Wl,-z,max-page-size=16384 -X github.com/metacubex/mihomo/constant.Version=v1.19.34-bluelayer.3" \
    -o "$work/mihomo-$abi" .
  install -m755 "$work/mihomo-$abi" "$root/src/main/jniLibs/$abi/libmihomo.so"
  printf 'Finished %s\n' "$abi"
done
