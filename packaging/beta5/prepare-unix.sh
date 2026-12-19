#!/usr/bin/env bash
set -euo pipefail
target="${BLUELAYER_BUILD_TARGET:?}"
case "$target" in
  aarch64-apple-darwin) src=Bluelayer_1.0.7-beta.4_arm64.dmg ;;
  x86_64-apple-darwin) src=Bluelayer_1.0.7-beta.4_x86_64.dmg ;;
  x86_64-unknown-linux-gnu) src=Bluelayer_1.0.7-beta.4-1ubuntu22.04.1_amd64.deb ;;
  *) exit 1 ;;
esac
gh release download v1.0.7-beta.4 -p "$src"
awk -v name="$src" '$2 == name {print}' docs/SHA256SUMS-1.0.7-beta.4.txt | shasum -a 256 -c -
mkdir -p src-tauri/{resources,sidecar}
tmp=$(mktemp -d)
if [[ "$target" == *darwin ]]; then
  hdiutil attach -readonly -nobrowse -mountpoint "$tmp" "$src"
  trap 'hdiutil detach "$tmp" || true' EXIT
  app="$tmp/Bluelayer.app/Contents"
  bin="$app/MacOS"
  res="$app/Resources"
else
  dpkg-deb -x "$src" "$tmp"
  bin="$tmp/usr/bin"
  res="$tmp/usr"
fi
# Keep both verified cores, service binaries and rules. The GUI is rebuilt from source.
for name in bluelayer-mihomo bluelayer-mihomo-alpha; do
  install -m755 "$bin/$name" "src-tauri/sidecar/$name-$target"
  "src-tauri/sidecar/$name-$target" -v
done
for file in Country.mmdb geosite.dat geoip.dat; do
  item=$(find "$res" -type f -iname "$file" -print | sed -n '1p')
  test -s "$item"
  cp "$item" "src-tauri/resources/$file"
done
for name in bluelayer-mihomo-service bluelayer-mihomo-service-install bluelayer-mihomo-service-uninstall; do
  if [[ "$target" == *darwin ]]; then
    install -m755 "$(find "$res" -type f -name "$name" -print | sed -n '1p')" "src-tauri/resources/$name"
  else
    install -m755 "$bin/$name" "src-tauri/sidecar/$name-$target"
  fi
done
if [[ "$target" == *darwin ]]; then
  cp scripts/{set_dns,unset_dns}.sh src-tauri/resources/
  node scripts/check-service-architecture.mjs "$target"
fi
