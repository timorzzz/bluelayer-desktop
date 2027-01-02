#!/usr/bin/env bash
# Run as the desktop user, with Bluelayer closed. Pass the DEB and the
# 64-character SHA-256 from the release. Legacy prerm runs before unpacking.
set -euo pipefail
[[ $# == 2 && $2 =~ ^[a-f0-9]{64}$ && $EUID != 0 ]] || {
  echo '请以桌面用户运行 bash upgrade.sh 安装包.deb 官方SHA256' >&2
  exit 2
}
deb=$(realpath -e -- "$1")
[[ $(sha256sum < "$deb" | cut -d ' ' -f1) == "$2" ]] || { echo 'SHA256 校验失败' >&2; exit 1; }
[[ $(dpkg-deb -f "$deb" Package) == bluelayer && $(dpkg-deb -f "$deb" Architecture) == amd64 ]]
[[ $(dpkg-deb -f "$deb" Version) == 1.0.7-beta.13-1ubuntu22.04.1 ]]
unit=bluelayer-mihomo-service.service
file=/etc/systemd/system/$unit
restore=no
if [[ -f $file && ! -L $file ]] && systemctl is-enabled --quiet "$unit"; then
  case $(systemctl show --property=ActiveState --value "$unit") in
    active) restore=active ;;
    inactive) restore=inactive ;;
    *) echo '服务状态异常或正在切换，请先检查服务' >&2; exit 1 ;;
  esac
fi
sudo apt-get install "$deb"
[[ $(dpkg-query -W -f='${Status} ${Version}' bluelayer) == 'install ok installed 1.0.7-beta.13-1ubuntu22.04.1' ]]
if [[ $restore != no && ! -e $file && ! -L $file ]]; then
  sudo /usr/bin/bluelayer-mihomo-service-install
  if [[ $restore == inactive ]]; then sudo systemctl stop "$unit"; fi
fi
if [[ $restore != no ]]; then
  systemctl is-enabled --quiet "$unit"
  [[ $(systemctl show --property=ActiveState --value "$unit") == "$restore" ]]
fi
echo 'Bluelayer 1.0.7-beta.13 升级完成'
