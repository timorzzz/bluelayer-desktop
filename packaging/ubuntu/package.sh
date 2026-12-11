#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
source /etc/os-release
[[ "$ID:$VERSION_ID" = ubuntu:22.04 && "$(getconf GNU_LIBC_VERSION)" = 'glibc 2.35' ]]
deb="$1"
out="$2"
mkdir -p "$out"
out=$(realpath "$out")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
dpkg-deb -R "$deb" "$tmp/root"
app_version=$(node -p 'require("./package.json").version')
test "$(dpkg-deb -f "$deb" Version)" = "$app_version"
export BL_PACKAGE_VERSION="${app_version}-${BLUELAYER_DEB_REVISION:-1ubuntu22.04.1}"
dpkg --validate-version "$BL_PACKAGE_VERSION"
cd "$tmp"
mkdir debian
cat >debian/control <<'CONTROL'
Source: bluelayer
Section: net
Priority: optional
Maintainer: Bluelayer <packaging@localhost>
Standards-Version: 4.6.0

Package: bluelayer
Architecture: amd64
Description: Bluelayer desktop client
CONTROL
binaries=(root/usr/bin/bluelayer{,-mihomo,-mihomo-alpha,-mihomo-service,-mihomo-service-install,-mihomo-service-uninstall})
args=()
for binary in "${binaries[@]}"; do
  test -x "$binary"
  readelf -h "$binary" | grep -F 'Advanced Micro Devices X86-64' >/dev/null
  highest=$(readelf -WV "$binary" | sed -nE 's/.*Name: GLIBC_([0-9.]+).*/\1/p' | sort -V | tail -1)
  if [[ -n "$highest" ]]; then
    dpkg --compare-versions "$highest" le 2.35
    echo "${binary##*/} GLIBC_$highest"
  else
    echo "${binary##*/} no versioned GLIBC dependency"
  fi
  if readelf -d "$binary" | grep 'NEEDED' >/dev/null; then
    args+=("-e$binary")
  fi
done
deps=$(dpkg-shlibdeps -O "${args[@]}")
export BL_DEPS="${deps#shlibs:Depends=}"
python3 - <<'PY'
from pathlib import Path
import os,re
p=Path('root/DEBIAN/control')
s=p.read_text()
actual=os.environ['BL_DEPS'].split(', ')
assert any(d.startswith('libc6 (>= ') for d in actual), actual
declared=re.search(r'^Depends: (.*)$',s,re.M).group(1).split(', ')
# Keep explicit dependencies such as the tray library that is opened at run time.
names={d.split(' ')[0] for d in actual}
deps=actual + [d for d in declared if d.split(' ')[0] not in names]
s,n=re.subn(r'^Depends: .*$', 'Depends: '+', '.join(deps),s,flags=re.M)
assert n==1
s,n=re.subn(r'^Version: .+$', 'Version: '+os.environ['BL_PACKAGE_VERSION'],s,flags=re.M)
assert n==1
p.write_text(s)
PY
target="$out/Bluelayer_${BL_PACKAGE_VERSION}_amd64.deb"
dpkg-deb --root-owner-group -Zxz -z5 --build root "$target"
dpkg-deb -f "$target" Package Version Architecture Depends
(cd "$out" && sha256sum *.deb > SHA256.txt)
