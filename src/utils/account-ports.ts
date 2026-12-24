import type { BaseConfig } from 'tauri-plugin-mihomo-api'

// Match the native defaults only when the user has no saved value.
export function getPortSettings(verge: IVergeConfig | undefined, liveMixedPort?: number) {
  return {
    mixedPort: verge?.verge_mixed_port ?? liveMixedPort ?? 17897,
    socksPort: verge?.verge_socks_port ?? 17898,
    socksEnabled: verge?.verge_socks_enabled ?? false,
    httpPort: verge?.verge_port ?? 17899,
    httpEnabled: verge?.verge_http_enabled ?? false,
    redirPort: verge?.verge_redir_port ?? 17895,
    redirEnabled: verge?.verge_redir_enabled ?? false,
    tproxyPort: verge?.verge_tproxy_port ?? 17896,
    tproxyEnabled: verge?.verge_tproxy_enabled ?? false,
  }
}

const validPort = (port?: number) =>
  port !== undefined && Number.isInteger(port) && port > 0 && port <= 65535
    ? port
    : undefined

export function getAccountPorts(
  verge: IVergeConfig | undefined,
  core?: Pick<BaseConfig, 'mixedPort' | 'port' | 'socksPort'>,
) {
  const mixed = validPort(verge?.verge_mixed_port) ?? validPort(core?.mixedPort)

  // Disabled listeners retain their settings. Even with system proxy on,
  // show the mixed endpoint unless the user enabled a dedicated port.
  const resolve = (enabled?: boolean, saved?: number, live?: number) => {
    if (!verge) return validPort(live) ?? mixed
    if (!enabled) return mixed
    return validPort(saved ?? live) ?? mixed
  }

  return {
    http: resolve(verge?.verge_http_enabled, verge?.verge_port, core?.port),
    socks: resolve(verge?.verge_socks_enabled, verge?.verge_socks_port, core?.socksPort),
  }
}
