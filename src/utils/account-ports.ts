import type { BaseConfig } from 'tauri-plugin-mihomo-api'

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
