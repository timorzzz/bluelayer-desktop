#!/usr/bin/env bash
set -euo pipefail
target="${BLUELAYER_BUILD_TARGET:?}"
case "$target" in
  aarch64-apple-darwin) src=Bluelayer_1.0.7-beta.5_arm64.dmg ;;
  x86_64-apple-darwin) src=Bluelayer_1.0.7-beta.5_x86_64.dmg ;;
  x86_64-unknown-linux-gnu) src=Bluelayer_1.0.7-beta.5-1ubuntu22.04.1_amd64.deb ;;
  *) echo "Unsupported target: $target" >&2; exit 1 ;;
esac

# Only reuse the two cores and the geodata from the verified beta.5 installer.
tmp=$(mktemp -d)
mounted=false
cleanup() {
  if [[ "$mounted" = true ]]; then
    hdiutil detach "$tmp/root" || return 1
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
gh release download v1.0.7-beta.5 -p "$src" --dir "$tmp"
unset GH_TOKEN GITHUB_TOKEN
expected=$(awk -v name="$src" '$2 == name {print $1}' docs/SHA256SUMS-1.0.7-beta.5.txt)
[[ "$expected" =~ ^[0-9a-f]{64}$ ]]
(cd "$tmp" && printf '%s  %s\n' "$expected" "$src" | shasum -a 256 -c -)
mkdir -p src-tauri/{resources,sidecar} "$tmp/root"
if [[ "$target" == *darwin ]]; then
  hdiutil attach -readonly -nobrowse -mountpoint "$tmp/root" "$tmp/$src"
  mounted=true
  bin="$tmp/root/Bluelayer.app/Contents/MacOS"
  res="$tmp/root/Bluelayer.app/Contents/Resources"
else
  dpkg-deb -x "$tmp/$src" "$tmp/root"
  bin="$tmp/root/usr/bin"
  res="$tmp/root/usr"
fi
for name in bluelayer-mihomo bluelayer-mihomo-alpha; do
  install -m755 "$bin/$name" "src-tauri/sidecar/$name-$target"
  "src-tauri/sidecar/$name-$target" -v
done
for file in Country.mmdb geosite.dat geoip.dat; do
  item=$(find "$res" -type f -iname "$file" -print | sed -n '1p')
  test -s "$item"
  cp "$item" "src-tauri/resources/$file"
done
cleanup
trap - EXIT

# The service IPC for memory-only configuration changed in beta.6.
services=(bluelayer-mihomo-service bluelayer-mihomo-service-install bluelayer-mihomo-service-uninstall)
cargo build --locked --release --target "$target" -p clash_verge_service_ipc --features standalone \
  --bin "${services[0]}" --bin "${services[1]}" --bin "${services[2]}"
for name in "${services[@]}"; do
  service="${CARGO_TARGET_DIR:-target}/$target/release/$name"
  if [[ "$target" == *darwin ]]; then
    dest="src-tauri/resources/$name"
  else
    dest="src-tauri/sidecar/$name-$target"
  fi
  install -m755 "$service" "$dest"
  cmp "$service" "$dest"
done
if [[ "$target" == *darwin ]]; then
  cp scripts/{set_dns,unset_dns}.sh src-tauri/resources/
  node scripts/check-service-architecture.mjs "$target"
  # Reuse the package, signature and native launch tests with the beta.10 UI fixture.
  cp packaging/macos/{fixture.js,window.swift,verify-dmg.sh} packaging/beta10/
fi
