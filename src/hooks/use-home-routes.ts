import { useLockFn } from 'ahooks'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useProfiles } from '@/hooks/use-profiles'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useAppData } from '@/providers/app-data-context'
import { currentSelectionScope, MANAGED_PROFILE_ID } from '@/services/managed-selection'
import { showNotice } from '@/services/notice-service'
import routeLatency from '@/services/route-latency'
import { isBuiltInProxy } from '@/utils/bluelayer-diagnostics'
import { chooseSmartRouteGroup } from '@/utils/home-route-group'

export type HomeRouteOption = {
  name: string
  record: any
  delay: number
  source: 'runtime'
  groupName?: string
  type?: string
  server?: string
  port?: number
}

type GroupSnapshot = {
  name?: string
  now?: string
  type?: string
  all?: Array<string | { name?: string; provider?: string; type?: string }>
}

type ProxySnapshot = {
  ambiguousProviderNames?: string[]
  groups?: GroupSnapshot[]
  global?: GroupSnapshot
  records?: Record<string, any>
}

type ManualGroup = { profileId: string | null; name: string } | null

const STORAGE_KEY_MANUAL_GROUP = 'clash-verge-manual-proxy-group'
const STORAGE_KEY_GROUP = 'clash-verge-selected-proxy-group'

const normalizePolicyName = (value?: unknown) =>
  typeof value === 'string'
    ? (value.trim() ? value : '')
    : typeof value === 'number'
      ? String(value)
      : ''

const profileScope = (uid?: string | null) =>
  uid && uid !== MANAGED_PROFILE_ID ? uid : currentSelectionScope()?.hash ?? null

const matchPolicy = (rules: unknown) => {
  if (!Array.isArray(rules)) return ''
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index]
    if (typeof rule?.type === 'string' && rule.type.toUpperCase() === 'MATCH') {
      const policy = normalizePolicyName(rule.proxy)
      if (policy) return policy
    }
  }
  return ''
}

// Rendering and a post-refresh test must apply the same selection rules, even
// when React has not rendered the freshly refetched proxy snapshot yet.
function resolveRoutes(
  proxies: ProxySnapshot | undefined,
  mode: string,
  rules: unknown,
  scope: string | null,
  manual: ManualGroup,
) {
  const records = proxies?.records ?? {}
  const ambiguous = new Set(proxies?.ambiguousProviderNames)
  const normalizeGroup = (group: GroupSnapshot, fallbackName?: string) => {
    const all = new Set<string>()
    const providers = new Map<string, string>()
    const names = new Set<string>()
    for (const item of Array.isArray(group.all) ? group.all : []) {
      const name = normalizePolicyName(typeof item === 'string' ? item : item?.name)
      if (!name) continue
      all.add(name)
      const member = typeof item === 'string' ? null : item
      if (isBuiltInProxy(name, records[name]?.type ?? member?.type)) continue
      names.add(name)
      if (!records[name] && !ambiguous.has(name) && member?.provider) providers.set(name, member.provider)
    }
    return {
      name: normalizePolicyName(group.name || fallbackName),
      now: normalizePolicyName(group.now),
      type: group.type,
      all: [...all],
      names: [...names],
      providers,
    }
  }

  const byName = new Map<string, ReturnType<typeof normalizeGroup>>()
  const register = (group?: GroupSnapshot, fallbackName?: string) => {
    if (!group) return
    const normalized = normalizeGroup(group, fallbackName)
    if (normalized.name && !byName.has(normalized.name) && normalized.names.length) {
      byName.set(normalized.name, normalized)
    }
  }
  const match = matchPolicy(rules)
  if (match) {
    register(
      proxies?.groups?.find(group => group.name === match)
        ?? (proxies?.global?.name === match ? proxies.global : records[match]),
      match,
    )
  }
  for (const group of proxies?.groups ?? []) {
    if (group.type === 'Selector') register(group)
  }

  const groups = [...byName.values()]
  let selected: ReturnType<typeof normalizeGroup> | undefined
  if (mode === 'global') {
    if (proxies?.global) selected = normalizeGroup(proxies.global, 'GLOBAL')
  } else if (mode !== 'direct') {
    const manualName = manual?.profileId === scope
      ? manual.name
      : scope && localStorage.getItem(`${STORAGE_KEY_MANUAL_GROUP}:${scope}`)
    const legacyName = scope && localStorage.getItem(`${STORAGE_KEY_GROUP}:${scope}`)
    selected = chooseSmartRouteGroup(groups, manualName, legacyName)
  }

  const group = mode === 'direct' ? 'DIRECT' : selected?.name ?? ''
  const fallback = mode === 'global' ? '' : selected?.all[0] || ''
  const proxy = mode === 'direct' ? 'DIRECT' : selected?.now || fallback
  const names = selected?.names ?? []
  const providers = selected?.providers ?? new Map<string, string>()
  // Exclude the currently connected node and delay history from the identity.
  const testNames = names.filter(name => !ambiguous.has(name))
  const key = JSON.stringify([scope, mode, group, testNames, [...providers]])
  return { scope, groups, records, selection: { group, proxy }, names, testNames, ambiguous, providers, key }
}

type TestOptions = { timeout?: number; refresh?: () => Promise<unknown> }
type Batch = { controller: AbortController; key?: string }

export const useHomeRoutes = () => {
  const {
    proxies, clashConfig, rules, refreshProxy, refreshClashConfig, refreshRules, isCoreDataPending,
  } = useAppData()
  const { current: currentProfile } = useProfiles()
  const { changeProxy } = useProxySelection({
    onSuccess: () => {
      refreshProxy()
    },
    onError: (error) => {
      showNotice.error('当前线路暂时无法切换', error)
      refreshProxy()
    },
  })

  const mode = clashConfig?.mode?.toLowerCase() || 'rule'
  const isGlobalMode = mode === 'global'
  const isDirectMode = mode === 'direct'
  const scope = profileScope(currentProfile?.uid)
  const [manualSelection, setManualSelection] = useState<ManualGroup>(null)
  const snapshot = useMemo(
    () => resolveRoutes(proxies, mode, rules, scope, manualSelection),
    [proxies, mode, rules, scope, manualSelection],
  )
  // Keep the immediate switch confirmation until the next core snapshot.
  const [confirmed, setConfirmed] = useState<{
    source: typeof snapshot.selection
    proxy: string
  } | null>(null)
  const currentNode = confirmed?.source === snapshot.selection ? confirmed.proxy : snapshot.selection.proxy
  const group = snapshot.selection.group

  const activeBatch = useRef<Batch | null>(null)
  const cancelRouteDelays = useCallback(() => activeBatch.current?.controller.abort(), [])
  useLayoutEffect(() => () => cancelRouteDelays(), [cancelRouteDelays])
  useLayoutEffect(() => {
    const batch = activeBatch.current
    if (batch?.key && batch.key !== snapshot.key) batch.controller.abort()
  }, [snapshot.key])

  const [delayVersion, setDelayVersion] = useState(0)
  useLayoutEffect(() => {
    if (!scope || !group || isDirectMode) return
    return routeLatency.subscribe(scope, group, () => setDelayVersion(value => value + 1))
  }, [scope, group, isDirectMode])

  const routeOptions = useMemo<HomeRouteOption[]>(() => {
    void delayVersion
    return snapshot.names.map(name => {
      const record = snapshot.records[name] || null
      return {
        name,
        record,
        delay: scope && !snapshot.ambiguous.has(name) ? routeLatency.getDelay(name, scope, group) : -1,
        source: 'runtime',
        groupName: group,
        type: normalizePolicyName(record?.type) || undefined,
        server: normalizePolicyName(record?.server) || undefined,
        port: typeof record?.port === 'number' ? record.port : undefined,
      }
    })
  }, [delayVersion, snapshot, scope, group])

  const changeGroup = useCallback(
    (newGroup: string) => {
      if (isGlobalMode || isDirectMode) return
      if (newGroup !== group) cancelRouteDelays()
      if (scope) localStorage.setItem(`${STORAGE_KEY_MANUAL_GROUP}:${scope}`, newGroup)
      setManualSelection({ profileId: scope, name: newGroup })
    },
    [isDirectMode, isGlobalMode, scope, group, cancelRouteDelays],
  )

  const primaryGroup = useMemo(() => {
    if (!group) return null
    return (
      snapshot.groups.find(item => item.name === group) ||
      (isGlobalMode
        ? {
            name: 'GLOBAL',
            now: currentNode,
            all: snapshot.names,
            type: 'Selector',
          }
        : isDirectMode
          ? { name: 'DIRECT', now: 'DIRECT', all: ['DIRECT'] }
          : null)
    )
  }, [isDirectMode, isGlobalMode, currentNode, snapshot, group])

  const switchRoute = useLockFn(async (item: HomeRouteOption) => {
    if (isDirectMode) return false
    if (!group || !await changeProxy(group, item.name, currentNode)) return false
    setConfirmed({ source: snapshot.selection, proxy: item.name })
    return true
  })

  const syncRouteToGlobal = useLockFn(async (routeName?: string) => {
    const targetProxy =
      normalizePolicyName(routeName) ||
      currentNode ||
      routeOptions[0]?.name ||
      ''

    if (!targetProxy || !await changeProxy(
      'GLOBAL', targetProxy, normalizePolicyName(proxies?.global?.now),
    )) return false

    setConfirmed({ source: snapshot.selection, proxy: targetProxy })
    return true
  })

  const selectDefaultRoute = useLockFn(async () => {
    const firstRoute = routeOptions[0]
    if (!firstRoute) return true
    return switchRoute(firstRoute)
  })

  const checkRouteDelays = useLockFn(async ({ timeout = 10000, refresh }: TestOptions = {}) => {
    const batch: Batch = { controller: new AbortController() }
    activeBatch.current = batch
    const { signal } = batch.controller
    try {
      let target = snapshot
      if (refresh) {
        await refresh()
        if (signal.aborted) return null
        const nextScope = profileScope(currentProfile?.uid)
        const [config, latest, policies] = await Promise.all([
          refreshClashConfig(), refreshProxy(), refreshRules(),
        ])
        if (signal.aborted || nextScope !== profileScope(currentProfile?.uid)) return null
        // A failed TanStack refetch can carry old cached data alongside isError.
        if (config.isError || latest.isError || policies.isError ||
            !config.data || !latest.data || !Array.isArray(policies.data?.rules)) {
          throw new Error('无法读取最新线路，请重试')
        }
        target = resolveRoutes(
          latest.data, config.data.mode?.toLowerCase() || 'rule', policies.data.rules,
          nextScope, manualSelection,
        )
      }
      const { testNames: names, providers, scope: testScope, selection } = target
      if (!testScope || !selection.group || !names.length) {
        return { testedCount: 0, successCount: 0 }
      }
      if (testScope !== profileScope(currentProfile?.uid)) return null
      batch.key = target.key
      const result = await routeLatency.run(names, testScope, selection.group, timeout, signal, providers)
      return signal.aborted || testScope !== profileScope(currentProfile?.uid) ? null : result
    } catch (error) {
      if (signal.aborted) return null
      throw error
    } finally {
      if (activeBatch.current === batch) activeBatch.current = null
    }
  })

  return {
    cancelRouteDelays,
    changeGroup,
    checkRouteDelays,
    currentNode,
    isLoadingRoutes: isCoreDataPending && !routeOptions.length,
    primaryGroup,
    groupOptions: snapshot.groups,
    routeOptions,
    selectedGroupName: group,
    selectDefaultRoute,
    syncRouteToGlobal,
    switchRoute,
  }
}
