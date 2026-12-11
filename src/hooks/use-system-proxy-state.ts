import { useRef } from 'react'
import { closeAllConnections } from 'tauri-plugin-mihomo-api'

import { useVerge } from '@/hooks/use-verge'
import { useAppData } from '@/providers/app-data-context'
import { getAutotemProxy, getSystemProxy } from '@/services/cmds'
import { queryClient } from '@/services/query-client'

export const useSystemProxyState = () => {
  const { verge, patchVerge } = useVerge()
  const { sysproxy, autoproxy, clashConfig } = useAppData()

  const {
    enable_system_proxy,
    proxy_auto_config,
    proxy_host,
    verge_mixed_port,
  } = verge ?? {}

  const host = proxy_host || '127.0.0.1'
  const port = verge_mixed_port || clashConfig?.mixedPort || 17897
  const matchesPac = (actual: typeof autoproxy) =>
    Boolean(actual?.enable && actual.url === `http://${host}:${actual.pac_port}/commands/pac`)
  const indicator = proxy_auto_config
    ? matchesPac(autoproxy)
    : Boolean(sysproxy?.enable && sysproxy.server === `${host}:${port}`)
  const pendingRef = useRef<boolean | null>(null)
  const busyRef = useRef(false)

  const toggleSystemProxy = async (enabled: boolean) => {
    pendingRef.current = enabled

    if (busyRef.current) return
    busyRef.current = true

    try {
      while (pendingRef.current !== null) {
        const target = pendingRef.current
        pendingRef.current = null
        if (!target && verge?.auto_close_connection) {
          await closeAllConnections().catch(() => {})
        }
        await patchVerge({ enable_system_proxy: target })
        let confirmed = false
        for (const delay of [0, 150, 350]) {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          if (proxy_auto_config) {
            const actual = await getAutotemProxy()
            queryClient.setQueryData(['getAutotemProxy'], actual)
            confirmed = matchesPac(actual) === target
          } else {
            const actual = await getSystemProxy()
            queryClient.setQueryData(['getSystemProxy'], actual)
            confirmed = Boolean(actual?.enable && actual.server === `${host}:${port}`) === target
          }
          if (confirmed) break
        }
        if (!confirmed) throw new Error('系统代理设置未生效')
      }
    } finally {
      busyRef.current = false
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['getVergeConfig'] }),
        queryClient.invalidateQueries({ queryKey: ['getSystemProxy'] }),
        queryClient.invalidateQueries({ queryKey: ['getAutotemProxy'] }),
      ])
    }
  }

  const invalidateProxyState = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['getSystemProxy'] }),
      queryClient.invalidateQueries({ queryKey: ['getAutotemProxy'] }),
    ])

  return {
    indicator,
    configState: enable_system_proxy ?? false,
    toggleSystemProxy,
    invalidateProxyState,
  }
}
