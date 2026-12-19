import { ErrorOutlineRounded } from '@mui/icons-material'
import { Button, CircularProgress, Dialog, Stack, Typography } from '@mui/material'

import {
  dismissPanelError,
  openPanelPage,
  panelTitles,
  useBluelayerState,
} from '@/services/bluelayer'

export function PanelLoadingDialog() {
  const { panel } = useBluelayerState()
  if (!panel) return null

  const title = panelTitles[panel.page]
  const loading = panel.status === 'loading'
  return (
    <Dialog
      open
      aria-labelledby="panel-load-title"
      aria-describedby="panel-load-description"
      onClose={loading ? undefined : dismissPanelError}
      disableEscapeKeyDown={loading}
      transitionDuration={0}
      slotProps={{
        paper: { sx: { width: 304, borderRadius: 3, p: 3, textAlign: 'center' } },
        backdrop: { sx: { bgcolor: 'rgba(18, 36, 68, .36)' } },
      }}
    >
      <Stack spacing={1.25} alignItems="center" role={loading ? 'status' : 'alert'}>
        {loading ? (
          <CircularProgress size={32} aria-label="正在加载" sx={{ color: '#2688ea' }} />
        ) : (
          <ErrorOutlineRounded sx={{ fontSize: 34, color: '#da6734' }} />
        )}
        <Typography id="panel-load-title" sx={{ color: '#243047', fontSize: 17, fontWeight: 700 }}>
          {loading ? `正在加载${title}` : `${title}加载失败`}
        </Typography>
        <Typography id="panel-load-description" sx={{ color: '#5d6c84', fontSize: 14 }}>
          {panel.status === 'loading' ? '页面准备好后会自动打开' : panel.message}
        </Typography>
        {!loading && (
          <Stack direction="row" spacing={2} sx={{ pt: 1 }}>
            <Button onClick={dismissPanelError}>关闭</Button>
            <Button variant="contained" disableElevation onClick={() => void openPanelPage(panel.page)}>
              重试
            </Button>
          </Stack>
        )}
      </Stack>
    </Dialog>
  )
}
