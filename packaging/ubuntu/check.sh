#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
source /etc/os-release
[[ "$ID:$VERSION_ID" = ubuntu:22.04 && "$(getconf GNU_LIBC_VERSION)" = 'glibc 2.35' ]]
test "$(dpkg-query -W -f='${Status}' bluelayer)" = 'install ok installed'
test "$(dpkg-query -W -f='${Version}' bluelayer)" = "${EXPECTED_DEB_VERSION:?expected package version required}"
dpkg-query -W -f='${Package} ${Version}\n' libc6 libwebkit2gtk-4.1-0 bluelayer
for name in bluelayer bluelayer-mihomo-service bluelayer-mihomo-service-install bluelayer-mihomo-service-uninstall; do
  libs=$(ldd -r "/usr/bin/$name" 2>&1)
  if grep -E 'not found|undefined symbol' <<< "$libs"; then exit 1; fi
done
/usr/bin/bluelayer-mihomo -v
/usr/bin/bluelayer-mihomo-alpha -v
entry=$(find /usr/share/applications -iname bluelayer.desktop -print -quit)
test -f "$entry"
grep -E '^Exec=(/usr/bin/)?bluelayer( |$)' "$entry"
if [[ "${1:-}" = gui ]]; then
  # An EWMH window manager supplies the same top-level window list as a desktop session.
  if ! command -v openbox >/dev/null || ! command -v wmctrl >/dev/null; then
    sudo apt-get install -y --no-install-recommends openbox wmctrl
  fi
  tmp=$(mktemp -d)
  export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" XDG_DATA_HOME="$tmp/data"
  export LANG=C.UTF-8 LC_ALL=C.UTF-8 GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1
  mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
  openbox >"$tmp/wm.log" 2>&1 &
  wm=$!
  for i in {1..40}; do wmctrl -m >/dev/null 2>&1 && break; sleep .25; done
  wmctrl -m
  /usr/bin/bluelayer >"$tmp/launch.log" 2>&1 &
  pid=$!
  trap 'kill "$pid" "$wm" 2>/dev/null || true; rm -rf "$tmp"' EXIT
  for i in {1..75}; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    while read -r id; do
      props=$(xprop -id "$id" _NET_WM_PID WM_CLASS _NET_WM_NAME)
      grep -Eiq 'bluelayer' <<< "$props" || continue
      grep -Eq "_NET_WM_PID.*= $pid$" <<< "$props" || continue
      info=$(xwininfo -id "$id")
      grep -Fq 'Map State: IsViewable' <<< "$info" || continue
      width=$(awk '/Width:/{print $2; exit}' <<< "$info")
      height=$(awk '/Height:/{print $2; exit}' <<< "$info")
      (( width >= 600 && height >= 400 )) || continue
      grep -q 'network_check' "$tmp/launch.log" || continue
      echo "Visible Bluelayer desktop window after frontend initialization: ${width}x${height}"
      printf '%s\n' "$props"
      exit 0
    done < <(wmctrl -l | awk '{print $1}')
    sleep 1
  done
  wmctrl -lpGx
  xwininfo -root -tree | head -100 || true
  tail -45 "$tmp/launch.log"
  exit 1
fi
