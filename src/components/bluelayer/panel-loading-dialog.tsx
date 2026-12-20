import { CheckCircleOutlineRounded, ErrorOutlineRounded } from '@mui/icons-material'
import { Button, CircularProgress, Dialog, Stack, Typography } from '@mui/material'
import { useLockFn } from 'ahooks'
import { type ReactNode, useState } from 'react'

import {
  dismissCheckoutNotice,
  dismissPanelError,
  openPanelPage,
  openPurchasePage,
  panelTitles,
  refreshBluelayerSubscription,
  useBluelayerState,
} from '@/services/bluelayer'

type PanelDialogProps = {
  status: 'loading' | 'failed' | 'success'
  title: string
  description: string
  onClose: () => void
  children?: ReactNode
}

function PanelDialog({ status, title, description, onClose, children }: PanelDialogProps) {
  const loading = status === 'loading'
  return (
    <Dialog
      open
      aria-labelledby="panel-load-title"
      aria-describedby="panel-load-description"
      onClose={loading ? undefined : onClose}
      disableEscapeKeyDown={loading}
      transitionDuration={0}
      slotProps={{
        paper: { sx: { width: 304, borderRadius: 3, p: 3, textAlign: 'center' } },
        backdrop: { sx: { bgcolor: 'rgba(18, 36, 68, .36)' } },
      }}
    >
      <Stack spacing={1.25} alignItems="center" role={status === 'failed' ? 'alert' : 'status'}>
        {loading ? (
          <CircularProgress size={32} aria-label="正在加载" sx={{ color: '#2688ea' }} />
        ) : status === 'failed' ? (
          <ErrorOutlineRounded sx={{ fontSize: 34, color: '#da6734' }} />
        ) : (
          <CheckCircleOutlineRounded sx={{ fontSize: 34, color: '#2688ea' }} />
        )}
        <Typography id="panel-load-title" sx={{ color: '#243047', fontSize: 17, fontWeight: 700 }}>
          {title}
        </Typography>
        <Typography id="panel-load-description" sx={{ color: '#5d6c84', fontSize: 14 }}>
          {description}
        </Typography>
        {!loading && (
          <Stack direction="row" spacing={2} sx={{ pt: 1 }}>
            {children}
          </Stack>
        )}
      </Stack>
    </Dialog>
  )
}

function SyncFailedDialog() {
  const [retry, setRetry] = useState<'idle' | 'loading' | 'failed'>('idle')
  const retrySync = useLockFn(async () => {
    setRetry('loading')
    try {
      await refreshBluelayerSubscription()
      dismissCheckoutNotice()
    } catch {
      setRetry('failed')
    }
  })

  return (
    <PanelDialog
      status={retry === 'loading' ? 'loading' : 'failed'}
      title={retry === 'loading' ? '正在同步线路' : '线路同步失败'}
      description={
        retry === 'loading'
          ? '套餐信息已更新，正在获取最新线路。'
          : retry === 'failed'
            ? '暂时无法获取线路，请稍后重试。'
            : '套餐信息已更新，线路暂时无法同步，请稍后重试。'
      }
      onClose={dismissCheckoutNotice}
    >
      <Button onClick={dismissCheckoutNotice}>稍后再说</Button>
      <Button variant="contained" disableElevation onClick={() => void retrySync()}>
        重试同步
      </Button>
    </PanelDialog>
  )
}

export function PanelLoadingDialog() {
  const { panel, authenticated, checkoutNotice, session } = useBluelayerState()
  if (panel) {
    const title = panelTitles[panel.page]
    return (
      <PanelDialog
        status={panel.status}
        title={panel.status === 'loading' ? `正在加载${title}` : `${title}加载失败`}
        description={panel.status === 'loading' ? '页面准备好后会自动打开' : panel.message}
        onClose={dismissPanelError}
      >
        <Button onClick={dismissPanelError}>关闭</Button>
        <Button variant="contained" disableElevation onClick={() => void openPanelPage(panel.page)}>
          重试
        </Button>
      </PanelDialog>
    )
  }

  if (!authenticated || !checkoutNotice) return null
  if (checkoutNotice === 'sync-failed') return <SyncFailedDialog />

  const recharged = checkoutNotice === 'recharged'
  const balance = session?.userInfo.balance
  const buy = () => {
    dismissCheckoutNotice()
    void openPurchasePage()
  }
  return (
    <PanelDialog
      status="success"
      title={recharged ? '充值已到账' : '套餐购买成功'}
      description={
        recharged
          ? `${balance != null ? `当前余额为 ${balance}。` : ''}现在去购买套餐吗？`
          : '客户端已同步最新的套餐信息和线路。'
      }
      onClose={dismissCheckoutNotice}
    >
      {recharged && <Button onClick={dismissCheckoutNotice}>稍后再说</Button>}
      <Button variant="contained" disableElevation onClick={recharged ? buy : dismissCheckoutNotice}>
        {recharged ? '去购买套餐' : '知道了'}
      </Button>
    </PanelDialog>
  )
}
