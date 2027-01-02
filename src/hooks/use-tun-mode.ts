import { useVerge } from '@/hooks/use-verge'
import { useAppData } from '@/providers/app-data-context'
import { queryClient } from '@/services/query-client'
import getSystem from '@/utils/get-system'

export const WINDOWS_TUN_HINT =
  '请在“设置”中点击“虚拟网卡模式”旁的扳手安装或启动服务，或完全退出后以管理员身份运行 Bluelayer。'

export const useTunMode = () => {
  const { verge, patchVerge } = useVerge()
  const { clashConfig, refreshClashConfig } = useAppData()
  const windows = getSystem() === 'windows'
  const enabled = windows ? clashConfig?.tun?.enable === true : Boolean(verge?.enable_tun_mode)

  const setTunMode = async (target: boolean) => {
    // On Windows the adapter and WinINET proxy are independent switches.
    const patch: Partial<IVergeConfig> = { enable_tun_mode: target }
    if (!windows && target && verge?.enable_system_proxy) patch.enable_system_proxy = false

    let confirmed: boolean
    try {
      await patchVerge(patch)
    } finally {
      const [runtime] = await Promise.all([
        refreshClashConfig(),
        queryClient.invalidateQueries({ queryKey: ['getSystemProxy'] }),
        queryClient.invalidateQueries({ queryKey: ['getAutotemProxy'] }),
        windows && queryClient.invalidateQueries({ queryKey: ['getSystemState'] }),
        windows && queryClient.invalidateQueries({ queryKey: ['windowsServiceRegistered'] }),
      ])
      confirmed = !runtime.isError && runtime.data?.tun?.enable === target
    }
    if (windows && !confirmed) {
      throw new Error('内核未确认虚拟网卡状态')
    }
  }

  return { enabled, setTunMode, windows }
}
