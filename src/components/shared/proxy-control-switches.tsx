import {
  BuildRounded,
  DeleteForeverRounded,
  PauseCircleOutlineRounded,
  PlayCircleOutlineRounded,
  SettingsRounded,
  WarningRounded,
} from '@mui/icons-material'
import { Box, Typography, alpha, useTheme } from '@mui/material'
import { ask } from '@tauri-apps/plugin-dialog'
import { useLockFn } from 'ahooks'
import React, { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DialogRef, Switch, TooltipIcon } from '@/components/base'
import { SysproxyViewer } from '@/components/setting/mods/sysproxy-viewer'
import { TunViewer } from '@/components/setting/mods/tun-viewer'
import { useServiceInstaller } from '@/hooks/use-service-installer'
import { useServiceUninstaller } from '@/hooks/use-service-uninstaller'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useSystemState } from '@/hooks/use-system-state'
import { useTunMode, WINDOWS_TUN_HINT } from '@/hooks/use-tun-mode'
import { showNotice } from '@/services/notice-service'

interface ProxySwitchProps {
  label?: string
  onError?: (err: Error) => void
  noRightPadding?: boolean
}

interface SwitchRowProps {
  label: string
  active: boolean
  disabled?: boolean
  infoTitle: string
  onInfoClick?: () => void
  extraIcons?: React.ReactNode
  onToggle: (value: boolean) => Promise<void>
  onError?: (err: Error) => void
  highlight?: boolean
}

/**
 * 抽取的子组件：统一的开关 UI
 * active = 真实状态OS/配置 乐观更新
 */
const SwitchRow = ({
  label,
  active,
  disabled,
  infoTitle,
  onInfoClick,
  extraIcons,
  onToggle,
  onError,
  highlight,
}: SwitchRowProps) => {
  const theme = useTheme()
  const [checked, setChecked] = useState(active)
  const pendingRef = useRef(false)

  if (pendingRef.current) {
    if (active === checked) pendingRef.current = false
  } else if (checked !== active) {
    setChecked(active)
  }

  const handleChange = (_: React.ChangeEvent, value: boolean) => {
    pendingRef.current = true
    setChecked(value)
    onToggle(value)
      .catch((err: any) => {
        setChecked(active)
        onError?.(err)
      })
      .finally(() => {
        pendingRef.current = false
      })
  }

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        p: 1,
        pr: 2,
        borderRadius: 1.5,
        bgcolor: highlight
          ? alpha(theme.palette.success.main, 0.07)
          : 'transparent',
        opacity: disabled ? 0.6 : 1,
        transition: 'background-color 0.3s',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center' }}>
        {active ? (
          <PlayCircleOutlineRounded sx={{ color: 'success.main', mr: 1 }} />
        ) : (
          <PauseCircleOutlineRounded sx={{ color: 'text.disabled', mr: 1 }} />
        )}
        <Typography
          variant="subtitle1"
          sx={{ fontWeight: 500, fontSize: '15px' }}
        >
          {label}
        </Typography>
        <TooltipIcon
          title={infoTitle}
          icon={SettingsRounded}
          onClick={onInfoClick}
          sx={{ ml: 1 }}
        />
        {extraIcons}
      </Box>

      <Switch
        edge="end"
        disabled={disabled}
        checked={checked}
        onChange={handleChange}
      />
    </Box>
  )
}

const ProxyControlSwitches = ({
  label,
  onError,
  noRightPadding = false,
}: ProxySwitchProps) => {
  const { t } = useTranslation()
  const { enabled: tunEnabled, setTunMode, windows } = useTunMode()
  const { installServiceAndRestartCore } = useServiceInstaller()
  const isTunMode = label === t('settings.sections.system.toggles.tunMode')
  const { uninstallServiceAndRestartCore, registered, refreshRegistration } =
    useServiceUninstaller(windows && isTunMode)
  const [serviceBusy, setServiceBusy] = useState(false)
  const { indicator: systemProxyIndicator, toggleSystemProxy } =
    useSystemProxyState()
  const { isServiceOk, isTunModeAvailable, mutateSystemState } =
    useSystemState()

  const sysproxyRef = useRef<DialogRef>(null)
  const tunRef = useRef<DialogRef>(null)

  const showErrorNotice = useCallback(
    (msg: string) => showNotice.error(msg),
    [],
  )

  const handleTunToggle = async (value: boolean) => {
    if (value && !isTunModeAvailable) {
      if (windows) throw new Error(WINDOWS_TUN_HINT)
      const msgKey = 'settings.sections.proxyControl.tooltips.tunUnavailable'
      showErrorNotice(msgKey)
      throw new Error(t(msgKey))
    }
    await setTunMode(value)
  }

  const canUninstall = windows ? (registered ?? isServiceOk) : isServiceOk
  const uninstallTitle = !windows
    ? t('settings.sections.proxyControl.actions.uninstallService')
    : canUninstall
      ? '卸载 Bluelayer 虚拟网卡服务'
      : registered === false
        ? '未安装 Bluelayer 虚拟网卡服务'
        : '尚未确认虚拟网卡服务的安装状态'

  const manageService = useLockFn(async (action: 'install' | 'uninstall') => {
    if (action === 'uninstall' && !canUninstall) return
    setServiceBusy(true)
    try {
      if (action === 'install') {
        await installServiceAndRestartCore()
      } else {
        if (windows && !(await ask(
          '将关闭虚拟网卡并卸载 Bluelayer 后台服务，连接可能短暂中断。以后可点击扳手重新安装。是否继续？',
          { title: '卸载虚拟网卡服务', kind: 'warning' },
        ))) return
        if (tunEnabled) await handleTunToggle(false)
        await uninstallServiceAndRestartCore()
      }
    } catch (err) {
      showNotice.error(err)
    } finally {
      try {
        await Promise.all([mutateSystemState(), windows && refreshRegistration()])
      } finally {
        setServiceBusy(false)
      }
    }
  })

  const isSystemProxyMode =
    label === t('settings.sections.system.toggles.systemProxy') || !label

  return (
    <Box sx={{ width: '100%', pr: noRightPadding ? 1 : 2 }}>
      {isSystemProxyMode && (
        <SwitchRow
          label={t('settings.sections.proxyControl.fields.systemProxy')}
          active={systemProxyIndicator}
          infoTitle={t('settings.sections.proxyControl.tooltips.systemProxy')}
          onInfoClick={() => sysproxyRef.current?.open()}
          onToggle={(value) => toggleSystemProxy(value)}
          onError={onError}
          highlight={systemProxyIndicator}
        />
      )}

      {isTunMode && (
        <SwitchRow
          label={t('settings.sections.proxyControl.fields.tunMode')}
          active={tunEnabled}
          infoTitle={t('settings.sections.proxyControl.tooltips.tunMode')}
          onInfoClick={() => tunRef.current?.open()}
          onToggle={handleTunToggle}
          onError={(error) => {
            if (windows) showNotice.error('虚拟网卡切换失败', error)
            onError?.(error)
          }}
          disabled={serviceBusy || (!windows && !isTunModeAvailable && !tunEnabled)}
          highlight={tunEnabled}
          extraIcons={
            <>
              {!isTunModeAvailable && (
                <>
                  <TooltipIcon
                    title={windows ? WINDOWS_TUN_HINT : t('settings.sections.proxyControl.tooltips.tunUnavailable')}
                    icon={WarningRounded}
                    sx={{ color: 'warning.main', ml: 1 }}
                  />
                  <TooltipIcon
                    title={t(
                      'settings.sections.proxyControl.actions.installService',
                    )}
                    icon={BuildRounded}
                    color="primary"
                    disabled={serviceBusy}
                    onClick={() => void manageService('install')}
                    sx={{ ml: 1 }}
                  />
                </>
              )}
              {(windows || canUninstall) && (
                <TooltipIcon
                  title={uninstallTitle}
                  aria-label={uninstallTitle}
                  aria-disabled={!canUninstall || serviceBusy}
                  icon={DeleteForeverRounded}
                  color="secondary"
                  onClick={canUninstall && !serviceBusy ? () => void manageService('uninstall') : undefined}
                  sx={{ ml: 1, ...(!canUninstall || serviceBusy ? {
                    color: 'text.disabled', cursor: 'default', '& svg': { pointerEvents: 'none' },
                  } : {}) }}
                />
              )}
            </>
          }
        />
      )}

      <SysproxyViewer ref={sysproxyRef} />
      <TunViewer ref={tunRef} />
    </Box>
  )
}

export default ProxyControlSwitches
