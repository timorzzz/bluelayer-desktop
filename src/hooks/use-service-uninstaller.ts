import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useAppData } from '@/providers/app-data-context'
import {
  getRunningMode,
  restartCore,
  serviceRegistered,
  stopCore,
  uninstallService,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

import { useSystemState } from './use-system-state'

async function restoreCore() {
  showNotice.info('settings.statuses.clash.restarting')
  await restartCore()
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export const useServiceUninstaller = (isTunMode: boolean, windows: boolean) => {
  const { isServiceOk, isServiceMode } = useSystemState()
  const { refreshClashConfig } = useAppData()
  const registration = useQuery({
    // Registration survives a stopped daemon. Recheck when its IPC or owner changes.
    queryKey: ['serviceRegistered', isServiceOk, isServiceMode],
    queryFn: serviceRegistered,
    enabled: isTunMode,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    staleTime: 0,
    refetchInterval: 30_000,
    retry: false,
  })

  const uninstallServiceAndRestartCore = useCallback(async (
    disableTun?: () => Promise<void>,
  ) => {
    // Windows owns the handover in Rust. On Unix, check the current owner
    // instead of interrupting an independent sidecar based on a cached mode.
    const managed = !windows && (await getRunningMode()) === 'Service'
    if (windows || managed) await disableTun?.()
    if (managed) {
      const runtime = await refreshClashConfig()
      const tun = runtime.data?.tun
      // A valid snapshot can omit TUN when it has never been configured.
      // After an explicit disable, only an observed false acknowledges it.
      const unconfigured =
        tun == null ||
        (typeof tun === 'object' && !Array.isArray(tun) && tun.enable === undefined)
      const off = tun?.enable === false || (!disableTun && unconfigured)
      if (runtime.isError || !runtime.data || !off) {
        throw new Error('内核未确认虚拟网卡已关闭，已取消卸载。')
      }
      showNotice.info('settings.statuses.clash.stopping')
      await stopCore()
    }

    try {
      showNotice.info('settings.statuses.clashService.uninstalling')
      await uninstallService()
    } catch (error) {
      // Restore only a core that acknowledged our stop. Report a failed
      // recovery alongside the original failure, once, at the call site.
      if (managed) {
        try {
          await restoreCore()
        } catch (recovery) {
          throw new Error([errorText(error), errorText(recovery)].join('\n'))
        }
      }
      throw error
    }

    if (managed) await restoreCore()
    showNotice.success('settings.feedback.notifications.clashService.uninstallSuccess')
  }, [windows, refreshClashConfig])

  return {
    uninstallServiceAndRestartCore,
    registered: registration.isError ? undefined : registration.data,
    refreshRegistration: registration.refetch,
  }
}
