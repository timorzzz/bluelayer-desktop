#!/usr/bin/env bash
# Usage: bash unix-check.sh /absolute/path/to/verified.{dmg,deb}
# The parent job verifies the artifact SHA-256. Use a fresh hosted VM per artifact.
set -euo pipefail
export LC_ALL=C
fail() { printf 'ERROR %s\n' "$*" >&2; exit 1; }
[[ $# == 1 && $1 == /* && -f $1 && ! -L $1 ]] || fail 'Supply an absolute path to a verified package'
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == timorzzz/bluelayer-desktop &&
   ${BLUELAYER_TUN_TEST_RUNNER:-} == github-hosted && $EUID -ne 0 ]] || fail 'Use a disposable GitHub-hosted VM as the runner user'
sudo -n true
package=$1
scenario=${TEST_SCENARIO:-lifecycle}
previous=${package/beta.13/beta.12}
if [[ $scenario != lifecycle ]]; then
  [[ $previous != "$package" && -f $previous && ! -L $previous ]] || fail 'Missing verified prior package'
fi
os=$(uname -s)
name=bluelayer-mihomo-service
ipc=/tmp/bluelayer/$name.sock
unit=$name.service
job=system/uk.bluelayer.client.service
bundle=/Library/PrivilegedHelperTools/uk.bluelayer.client.service.bundle
case "$os:$package" in
  Darwin:*.dmg)
    registration=/Library/LaunchDaemons/uk.bluelayer.client.service.plist
    [[ ! -e $bundle && ! -L $bundle && ! -e /Library/Logs/Bluelayer ]] || fail 'Existing macOS installation'
    ;;
  Linux:*.deb)
    [[ -d /run/systemd/system && $(uname -m) == x86_64 ]] || fail 'Require native systemd on amd64'
    . /etc/os-release
    [[ $ID:$VERSION_ID == ubuntu:22.04 ]] || fail 'Use an Ubuntu 22.04 runner'
    registration=/etc/systemd/system/$unit
    [[ $(dpkg-deb -f "$package" Package) == bluelayer && $(dpkg-deb -f "$package" Architecture) == amd64 ]] || fail 'Unexpected DEB'
    if dpkg-query -W bluelayer >/dev/null 2>&1 || [[ -e /usr/bin/$name ]]; then fail 'Existing Linux installation'; fi
    ;;
  *) fail 'Package type must match the hosted OS' ;;
esac
[[ ! -e $registration && ! -L $registration && ! -e /tmp/bluelayer && ! -L /tmp/bluelayer ]] || fail 'Existing service or IPC path'
scratch=$(mktemp -d)
mount=$scratch/mount
mounted=0
started=0
cleanup() {
  local rc=$?
  trap - EXIT
  set +e
  if (( rc != 0 && started )); then
    if [[ $os == Darwin ]]; then
      sudo -n launchctl print "$job" 2>&1 | grep -E 'state =|pid =|last exit|Could not find' >&2
      sudo -n tail -20 /Library/Logs/Bluelayer/service-startup.log >&2
    else
      sudo -n journalctl --no-pager -n 20 -u "$unit" >&2
    fi
    sudo -n "$remove" || true
  fi
  if (( mounted )); then hdiutil detach "$mount" >/dev/null || exit 1; fi
  rm -rf "$scratch"
  exit "$rc"
}
trap cleanup EXIT

# A stale Unix socket can survive bootout. Require the manager to be clear and
# ENOENT or ECONNREFUSED, never count EACCES or an invalid HTTP response as idle.
check_ipc() {
  python3 - "$ipc" "$1" <<'PY'
import errno, http.client, socket, sys, time
path, expected = sys.argv[1:]
limit = time.monotonic() + 20
while True:
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(1.5)
            s.connect(path)
            if expected == 'ready':
                s.sendall(b'GET /magic HTTP/1.1\r\nHost: localhost\r\n'
                          b'X-IPC-Magic: Bluelayer service IPC channel; keep traffic isolated.\r\n'
                          b'Connection: close\r\n\r\n')
                with http.client.HTTPResponse(s) as response:
                    response.begin()
                    if response.status != 200 or response.read(128) != b'Tunglies!':
                        raise SystemExit('Invalid service IPC response')
                break
            detail = 'socket is still accepting connections'
    except (OSError, http.client.HTTPException) as exc:
        if expected == 'idle' and getattr(exc, 'errno', None) in (errno.ENOENT, errno.ECONNREFUSED):
            break
        detail = str(exc)
    if time.monotonic() >= limit:
        raise SystemExit('Expected IPC %s: %s' % (expected, detail))
    time.sleep(.2)
PY
}

job_unloaded() {
  local rc=0
  sudo -n launchctl print "$job" >"$scratch/job" 2>&1 || rc=$?
  [[ $rc == 113 ]] || grep -Fq 'Could not find service' "$scratch/job"
}

unit_state() {
  systemctl show "$unit" --no-pager --property="$1" --value
}

assert_removed() {
  local phase=$1 state
  [[ ! -e $registration && ! -L $registration ]] || fail "$phase registration remains"
  if [[ $os == Darwin ]]; then
    [[ ! -e $bundle && ! -L $bundle ]] || fail "$phase service bundle remains"
    job_unloaded || fail "$phase launchd job still present or query failed"
  else
    state=$(unit_state LoadState) || [[ $state == not-found ]] || fail "$phase systemd query failed"
    [[ $state == not-found && ! -L /etc/systemd/system/multi-user.target.wants/$unit ]] || fail "$phase systemd unit remains"
  fi
  check_ipc idle
  printf 'PASS %s: no registration, loaded job or IPC listener\n' "$phase"
}

assert_registered() {
  [[ -f $registration && ! -L $registration ]] || fail 'Registration file missing'
  if [[ $os == Darwin ]]; then
    [[ $(/usr/libexec/PlistBuddy -c 'Print Label' "$registration") == "${job#system/}" ]] || fail 'Unexpected launchd label'
    sudo -n cmp "$bin/$name" "$bundle/Contents/MacOS/$name"
  else
    [[ $(unit_state LoadState) == loaded && $(unit_state FragmentPath) == "$registration" ]] || fail 'Unit not loaded from expected file'
    systemctl is-enabled --quiet "$unit"
  fi
}

assert_running() {
  local phase=$1 process image
  check_ipc ready
  assert_registered
  if [[ $os == Darwin ]]; then
    sudo -n launchctl print "$job" >"$scratch/job"
    grep -Eq '^[[:space:]]*state = running' "$scratch/job" || fail "$phase launchd not running"
  else
    systemctl is-active --quiet "$unit"
    # dpkg may replace the inode without changing the binary during same-version reinstalls.
    process=/proc/$(unit_state MainPID)/exe
    image=$(sudo -n readlink "$process")
    [[ $image == "$bin/$name" || $image == "$bin/$name (deleted)" ]] || fail "$phase wrong daemon path"
    sudo -n cmp "$process" "$bin/$name" || fail "$phase obsolete daemon executable"
  fi
  printf 'PASS %s: registered, running, IPC GET /magic HTTP 200 as uid=%s\n' "$phase" "$EUID"
}

reinstall_deb() {
  sudo -n env DEBIAN_FRONTEND=noninteractive dpkg -i "$package"
  [[ $(dpkg-query -W -f='${Status}' bluelayer) == 'install ok installed' ]] || fail 'DEB not configured'
}

assert_removed 'clean VM'
if [[ $os == Darwin ]]; then
  mkdir "$mount"
  if [[ $scenario == upgrade ]]; then
    hdiutil verify "$previous"
    hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$previous"
    mounted=1
    ditto "$mount/Bluelayer.app" "$scratch/Bluelayer.app"
    hdiutil detach "$mount"
    mounted=0
    codesign --verify --deep --strict "$scratch/Bluelayer.app"
    path=$(find "$scratch/Bluelayer.app/Contents/Resources" -type f -name "$name-install")
    [[ -x $path ]] || fail 'Expected previous macOS installer'
    bin=${path%/*}
    remove=$bin/$name-uninstall
    started=1
    sudo -n "$path"
    assert_running 'installed beta.12'
    # DMG upgrades replace the application, leaving the privileged bundle intact.
    rm -rf "$scratch/Bluelayer.app"
    check_ipc ready
    sudo -n launchctl print "$job" >/dev/null
    [[ -f $registration && -d $bundle ]] || fail 'Registration missing after old app removed'
  fi
  hdiutil verify "$package"
  hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$package"
  mounted=1
  apps=("$mount"/*.app)
  [[ ${#apps[@]} == 1 && -d ${apps[0]} ]] || fail 'Expected one .app'
  app="$scratch/Bluelayer.app"
  ditto "${apps[0]}" "$app"
  hdiutil detach "$mount"
  mounted=0
  [[ $(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Contents/Info.plist") == uk.bluelayer.client ]] || fail 'Wrong bundle'
  codesign --verify --deep --strict "$app"
  path=$(find "$app/Contents/Resources" -type f -name "$name-install")
  [[ -f $path ]] || fail 'Missing or ambiguous macOS installer'
  bin=${path%/*}
else
  bin=/usr/bin
  sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 update
  if [[ $scenario == lifecycle ]]; then
    sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends "$package"
    assert_removed 'fresh DEB'
  else
    sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends "$previous"
    assert_removed 'fresh beta.12 DEB'
    remove=$bin/$name-uninstall
    started=1
    if [[ $scenario != optout ]]; then
      sudo -n "$bin/$name-install"
      assert_running 'beta.12 service before upgrade'
      if [[ $scenario == inactive ]]; then
        sudo -n systemctl stop "$unit"
        check_ipc idle
      fi
    fi
    printf 'y\n' | bash packaging/ubuntu/upgrade.sh "$package" "$PACKAGE_DIGEST"
    case "$scenario" in
      active) assert_running 'upgraded beta.12 service' ;;
      inactive) assert_registered
        [[ $(unit_state ActiveState) == inactive ]] || fail 'Expected stopped service'
        check_ipc idle
        echo 'PASS beta.12 enabled but stopped service remains stopped'
        sudo -n systemctl start "$unit"
        assert_running 'start service after upgrade' ;;
      optout) assert_removed 'opted out before upgrade' ;;
      *) fail 'unknown scenario' ;;
    esac
    if [[ $scenario != optout ]]; then
      sudo -n "$remove"
      assert_removed 'remove upgraded service'
    fi
    echo "PASS beta.12 DEB upgrade $scenario"
    exit 0
  fi
  [[ $(dpkg-query -W -f='${Version}' bluelayer) == "$(dpkg-deb -f "$package" Version)" ]] || fail 'Wrong installed package version'
  grep -q 'remove|0)' /var/lib/dpkg/info/bluelayer.prerm || fail 'Missing upgraded prerm'
fi
install=$bin/$name-install
remove=$bin/$name-uninstall
for file in "$bin/$name" "$install" "$remove"; do
  [[ -x $file && -f $file && ! -L $file ]] || fail "Missing shipped executable $file"
  if [[ $os == Darwin ]]; then
    [[ $(lipo -archs "$file") == "$(uname -m)" ]] || fail "Unexpected architecture $file"
    codesign --verify "$file"
  fi
done
printf 'Checking %s %s using %s\n' "$os" "$(uname -m)" "${package##*/}"
started=1
if [[ $os == Darwin && $scenario == upgrade ]]; then
  check_ipc ready
  sudo -n launchctl print "$job" >/dev/null
  echo 'PASS old launchd service survived DMG application replacement'
  sudo -n "$remove"
  assert_removed 'remove beta.12 service with beta.13'
fi
sudo -n "$install"
assert_running 'manual installation'
if [[ $os == Darwin ]]; then
  sudo -n launchctl bootout "$job"
else
  sudo -n systemctl stop "$unit"
fi
check_ipc idle
assert_registered
if [[ $os == Darwin ]]; then
  job_unloaded || fail 'Expected unloaded launchd job with retained plist'
else
  [[ $(unit_state ActiveState) == inactive ]] || fail 'Expected inactive unit'
fi
echo 'PASS stopped service retains registration without a live IPC listener'
sudo -n "$remove"
assert_removed 'removal while stopped'
sudo -n "$remove"
assert_removed 'repeat removal'
sudo -n "$install"
assert_running 'manual reinstall'
if [[ $os == Linux ]]; then
  reinstall_deb
  assert_running 'same-version DEB reinstall with service enabled'
fi
sudo -n "$remove"
assert_removed 'removal while running'
if [[ $os == Linux ]]; then
  reinstall_deb
  assert_removed 'same-version DEB reinstall after opt-out'
  sudo -n "$install"
  assert_running 'service before package removal'
  sudo -n dpkg --remove bluelayer
  assert_removed 'full package removal'
fi
echo 'PASS packaged service lifecycle'
