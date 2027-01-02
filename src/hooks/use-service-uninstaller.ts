import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'

import {
  restartCore,
  stopCore,
  uninstallService,
  windowsServiceRegistered,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

import { useSystemState } from './use-system-state'

const executeWithErrorHandling = async (
  operation: () => Promise<void>,
  loadingKey: string,
  successKey?: string,
) => {
  try {
    showNotice.info(loadingKey)
    await operation()
    if (successKey) {
      showNotice.success(successKey)
    }
  } catch (err) {
    showNotice.error(err)
    throw err
  }
}

export const useServiceUninstaller = (windowsTunRow: boolean) => {
  const { mutateSystemState, isServiceOk, isServiceMode } = useSystemState()
  const registration = useQuery({
    // The pipe may appear after the first SCM lookup during an upgrade.
    queryKey: ['windowsServiceRegistered', isServiceOk, isServiceMode],
    queryFn: windowsServiceRegistered,
    enabled: windowsTunRow,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    staleTime: 0,
    refetchInterval: 30_000,
    retry: false,
  })

  const uninstallServiceAndRestartCore = useCallback(async () => {
    if (windowsTunRow) {
      // The native command owns the service-to-sidecar handover on Windows.
      showNotice.info('settings.statuses.clashService.uninstalling')
      await uninstallService()
      showNotice.success('settings.feedback.notifications.clashService.uninstallSuccess')
      return
    }
    try {
      await executeWithErrorHandling(
        () => stopCore(),
        'settings.statuses.clash.stopping',
      )
      await executeWithErrorHandling(
        () => uninstallService(),
        'settings.statuses.clashService.uninstalling',
        'settings.feedback.notifications.clashService.uninstallSuccess',
      )
    } catch (ignore) {
    } finally {
      await executeWithErrorHandling(
        () => restartCore(),
        'settings.statuses.clash.restarting',
        'settings.feedback.notifications.clash.restartSuccess',
      )
      await mutateSystemState()
    }
  }, [mutateSystemState, windowsTunRow])

  return {
    uninstallServiceAndRestartCore,
    registered: registration.isError ? undefined : registration.data,
    refreshRegistration: registration.refetch,
  }
}
