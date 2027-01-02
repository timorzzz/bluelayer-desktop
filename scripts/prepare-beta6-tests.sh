#!/usr/bin/env bash
# Test only the runtime resources from the last verified desktop release.
set -euo pipefail
target="${BLUELAYER_BUILD_TARGET:?}"
version="${BLUELAYER_TEST_RELEASE:-1.0.7-beta.5}"
case "$target" in
  x86_64-pc-windows-msvc) src=Bluelayer_${version}_x64-setup.exe ;;
  aarch64-apple-darwin) src=Bluelayer_${version}_arm64.dmg ;;
  x86_64-apple-darwin) src=Bluelayer_${version}_x86_64.dmg ;;
  x86_64-unknown-linux-gnu) src=Bluelayer_${version}-1ubuntu22.04.1_amd64.deb ;;
  *) echo "Unsupported target $target" >&2; exit 1 ;;
esac
gh release download "v${version}" -p "$src"
expected=$(awk -v name="$src" '$2 == name {print $1}' "docs/SHA256SUMS-${version}.txt")
node -e '
  const [path, expected] = process.argv.slice(1)
  const hash = require("node:crypto").createHash("sha256")
  hash.update(require("node:fs").readFileSync(path))
  require("node:assert/strict").equal(hash.digest("hex"), expected)
' "$src" "$expected"
mkdir -p src-tauri/{resources,sidecar}
if [[ "$target" == *windows* ]]; then
  7z x -y -ooriginal "$src"
  cp -R original/resources/. src-tauri/resources/
  for name in bluelayer-mihomo bluelayer-mihomo-alpha; do
    cp "original/$name.exe" "src-tauri/sidecar/$name-$target.exe"
  done
  exit 0
fi
tmp=$(mktemp -d)
if [[ "$target" == *darwin ]]; then
  hdiutil attach -readonly -nobrowse -mountpoint "$tmp" "$src"
  trap 'hdiutil detach "$tmp"' EXIT
  bin="$tmp/Bluelayer.app/Contents/MacOS"
  res="$tmp/Bluelayer.app/Contents/Resources"
else
  dpkg-deb -x "$src" "$tmp"
  bin="$tmp/usr/bin"
  res="$tmp/usr"
fi
for name in bluelayer-mihomo bluelayer-mihomo-alpha; do
  install -m755 "$bin/$name" "src-tauri/sidecar/$name-$target"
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
