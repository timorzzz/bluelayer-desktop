import './assets/styles/index.scss'

import { ResizeObserver } from '@juggle/resize-observer'
import { QueryClientProvider } from '@tanstack/react-query'
import { ComposeContextProvider } from 'foxact/compose-context-provider'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { MihomoWebSocket } from 'tauri-plugin-mihomo-api'

import { BaseErrorBoundary } from './components/base'
import { PanelLoadingDialog } from './components/bluelayer/panel-loading-dialog'
import { hideInitialOverlay } from './pages/_layout/utils'
import { router } from './pages/_routers'
import { AppDataProvider } from './providers/app-data-provider'
import { WindowProvider } from './providers/window'
import { resumeLightweightSession } from './services/bluelayer'
import { FALLBACK_LANGUAGE, initializeLanguage } from './services/i18n'
import {
  preloadAppData,
  resolveThemeMode,
  getPreloadConfig,
} from './services/preload'
import { queryClient } from './services/query-client'
import {
  LoadingCacheProvider,
  ThemeModeProvider,
  UpdateStateProvider,
} from './services/states'
import { disableWebViewShortcuts } from './utils/disable-webview-shortcuts'

if (!window.ResizeObserver) {
  window.ResizeObserver = ResizeObserver
}

const mainElementId = 'root'
const container = document.getElementById(mainElementId)

if (!container) {
  throw new Error(`No container '${mainElementId}' found to render application`)
}

disableWebViewShortcuts()

const initializeApp = (initialThemeMode: 'light' | 'dark') => {
  document.documentElement.setAttribute('data-theme', initialThemeMode)

  const contexts = [
    <ThemeModeProvider key="theme" initialState={initialThemeMode} />,
    <LoadingCacheProvider key="loading" />,
    <UpdateStateProvider key="update" />,
  ]

  const root = createRoot(container)
  root.render(
    <React.StrictMode>
      <ComposeContextProvider contexts={contexts}>
        <BaseErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <WindowProvider>
              <AppDataProvider>
                <RouterProvider router={router} />
                <PanelLoadingDialog />
              </AppDataProvider>
            </WindowProvider>
          </QueryClientProvider>
        </BaseErrorBoundary>
      </ComposeContextProvider>
    </React.StrictMode>,
  )

  window.setTimeout(() => {
    hideInitialOverlay()
  }, 120)
}

const preloadTheme = async () => {
  try {
    return (await preloadAppData()).initialThemeMode
  } catch (error) {
    console.error(
      '[main.tsx] App bootstrap failed, falling back to default language:',
      error,
    )
    try {
      await initializeLanguage(FALLBACK_LANGUAGE)
    } catch (fallbackError) {
      console.error(
        '[main.tsx] Fallback language initialization failed:',
        fallbackError,
      )
    }
    return resolveThemeMode(getPreloadConfig())
  }
}

const bootstrap = async () => {
  // Language fallback must also wait for the handoff before mounting the gate.
  const [initialThemeMode, resumed] = await Promise.all([
    preloadTheme(),
    resumeLightweightSession(),
  ])
  if (resumed) hideInitialOverlay()
  initializeApp(initialThemeMode)
}

void bootstrap()

// Error handling
window.addEventListener('error', (event) => {
  console.error('[main.tsx] Global error:', event.error)
})

window.addEventListener('unhandledrejection', (event) => {
  console.error('[main.tsx] Unhandled promise rejection:', event.reason)
})

// Page close/refresh events
window.addEventListener('beforeunload', () => {
  // Clean up all WebSocket instances to prevent memory leaks
  MihomoWebSocket.cleanupAll()
})

// Page loaded event
window.addEventListener('DOMContentLoaded', () => {
  // Clean up all WebSocket instances to prevent memory leaks
  MihomoWebSocket.cleanupAll()
  window.setTimeout(() => {
    hideInitialOverlay()
  }, 800)
})
