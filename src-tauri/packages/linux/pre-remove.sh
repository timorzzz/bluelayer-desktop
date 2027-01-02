#!/usr/bin/env bash
# dpkg invokes the installed package's prerm before unpacking the new files.
# Only actual removal should disable the service. RPM uses 0 for final removal.
case "${1:-}" in
    remove|0)
        if [ -e /etc/systemd/system/bluelayer-mihomo-service.service ]; then
            /usr/bin/bluelayer-mihomo-service-uninstall || exit $?
        fi
        ;;
    *) exit 0 ;;
esac

if [ -f "/usr/share/applications/bluelayer.desktop" ]; then
    rm -vf "/usr/share/applications/bluelayer.desktop"
fi

update-desktop-database /usr/share/applications || true
