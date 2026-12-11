#!/bin/bash
set -euo pipefail
arch="$1"
dmg="$2"
client_dir="$3"
tests_dir="$(cd "$(dirname "$0")" && pwd)"
test "$(uname -m)" = "$arch"
hdiutil verify "$dmg"
mount_path="$(mktemp -d)"
install_dir="$(mktemp -d)"
app_pid=''
cleanup() {
  if [[ -n "$app_pid" ]]; then kill "$app_pid" 2>/dev/null || true; fi
  hdiutil detach "$mount_path" >/dev/null || true
  rmdir "$mount_path" 2>/dev/null || true
}
trap cleanup EXIT
hdiutil attach -readonly -mountpoint "$mount_path" -nobrowse "$dmg"
apps=("$mount_path"/*.app)
[[ -d "${apps[0]}" && ${#apps[@]} -eq 1 ]]
app="$install_dir/Bluelayer.app"
ditto "${apps[0]}" "$app"
plist="$app/Contents/Info.plist"
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$plist")" = uk.bluelayer.client
version=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$plist")
expected=$(cd "$client_dir" && node -p 'require("./package.json").version')
[[ "$version" = "$expected" || "$version" = "${expected%%-*}" ]]
exe="$app/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$plist")"
check_binary(){
  test -x "$1"
  test "$(lipo -archs "$1")" = "$arch"
  codesign --verify "$1"
}
check_binary "$exe"
for f in bluelayer-mihomo bluelayer-mihomo-alpha; do
  check_binary "$app/Contents/MacOS/$f"
  "$app/Contents/MacOS/$f" -v
done
for f in bluelayer-mihomo-service bluelayer-mihomo-service-install bluelayer-mihomo-service-uninstall; do
  path="$(find "$app/Contents/Resources" -type f -name "$f")"
  check_binary "$path"
done
codesign --verify --deep --strict "$app"
"$exe" > "$install_dir/launch.log" 2>&1 &
app_pid=$!
sleep 12
if ! kill -0 "$app_pid" 2>/dev/null; then tail -60 "$install_dir/launch.log"; exit 1; fi
swift "$tests_dir/window.swift" "$app_pid"
kill "$app_pid"
wait "$app_pid" || true
app_pid=''
(
  cd "$client_dir"
  TEST_MIHOMO="$app/Contents/MacOS/bluelayer-mihomo" python "$tests_dir/ui.py"
)
shasum -a 256 "$dmg"
