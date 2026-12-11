import { useLockFn } from 'ahooks'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useProfiles } from '@/hooks/use-profiles'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useAppData } from '@/providers/app-data-context'
import delayManager from '@/services/delay'
import { showNotice } from '@/services/notice-service'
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

type ProxyGroupOption = {
  name: string
  now: string
  all: string[]
  type?: string
}

type ProxyState = {
  proxyData: {
    groups: ProxyGroupOption[]
    records: Record<string, any>
  }
  selection: {
    group: string
    proxy: string
  }
  displayProxy: any
}

const STORAGE_KEY_MANUAL_GROUP = 'clash-verge-manual-proxy-group'
const STORAGE_KEY_GROUP = 'clash-verge-selected-proxy-group'
const STORAGE_KEY_PROXY = 'clash-verge-selected-proxy'

const normalizePolicyName = (value?: unknown) =>
  typeof value === 'string'
    ? (value.trim() ? value : '')
    : typeof value === 'number'
      ? String(value)
      : ''

const extractName = (item: unknown) =>
  typeof item === 'string'
    ? normalizePolicyName(item)
    : normalizePolicyName((item as { name?: unknown } | null)?.name)

export const useHomeRoutes = () => {
  const { proxies, clashConfig, refreshProxy, rules, isCoreDataPending } = useAppData()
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

  const [state, setState] = useState<ProxyState>({
    proxyData: {
      groups: [],
      records: {},
    },
    selection: {
      group: '',
      proxy: '',
    },
    displayProxy: null,
  })
  const [delayVersion, setDelayVersion] = useState(0)

  const mode = clashConfig?.mode?.toLowerCase() || 'rule'
  const isGlobalMode = mode === 'global'
  const isDirectMode = mode === 'direct'
  const currentProfileId = currentProfile?.uid || null

  const [manualSelection, setManualSelection] = useState<{
    profileId: string | null
    name: string
  } | null>(null)

  const matchPolicyName = useMemo(() => {
    if (!Array.isArray(rules)) return ''
    for (let index = rules.length - 1; index >= 0; index -= 1) {
      const rule = rules[index]
      if (!rule) continue

      if (
        typeof rule?.type === 'string' &&
        rule.type.toUpperCase() === 'MATCH'
      ) {
        const policy = normalizePolicyName(rule.proxy)
        if (policy) return policy
      }
    }
    return ''
  }, [rules])

  useEffect(() => {
    if (!proxies) return

    const groupsMap = new Map<string, ProxyGroupOption>()

    const registerGroup = (group: any, fallbackName?: string) => {
      if (!group && !fallbackName) return

      const rawName =
        typeof group?.name === 'string' && group.name.length > 0
          ? group.name
          : fallbackName
      const name = normalizePolicyName(rawName)
      if (!name || groupsMap.has(name)) return

      const rawAll = (
        Array.isArray(group?.all)
          ? (group.all as Array<string | { name?: string }>)
          : []
      ) as Array<string | { name?: string }>

      const allNames = rawAll
        .map((item) => extractName(item))
        .filter((value): value is string => value.length > 0)

      const uniqueAll = Array.from(new Set(allNames))
      if (!uniqueAll.some(member => !isBuiltInProxy(member, proxies.records?.[member]?.type))) return

      groupsMap.set(name, {
        name,
        now: normalizePolicyName(group?.now),
        all: uniqueAll,
        type: group?.type,
      })
    }

    if (matchPolicyName) {
      const matchGroup =
        proxies.groups?.find(
          (g: { name: string }) => g.name === matchPolicyName,
        ) ||
        (proxies.global?.name === matchPolicyName ? proxies.global : null) ||
        proxies.records?.[matchPolicyName]
      registerGroup(matchGroup, matchPolicyName)
    }

    ;(proxies.groups || [])
      .filter((g: { type?: string }) => g?.type === 'Selector')
      .forEach((selectorGroup: any) => registerGroup(selectorGroup))

    const filteredGroups = Array.from(groupsMap.values())

    let newProxy = ''
    let newDisplayProxy = null
    let newGroup = ''

    if (isDirectMode) {
      newGroup = 'DIRECT'
      newProxy = 'DIRECT'
      newDisplayProxy = proxies.records?.DIRECT || { name: 'DIRECT' }
    } else if (isGlobalMode && proxies.global) {
      newGroup = 'GLOBAL'
      newProxy = proxies.global.now || ''
      newDisplayProxy = proxies.records?.[newProxy] || null
    } else {
      const manualName = manualSelection?.profileId === currentProfileId
        ? manualSelection.name
        : currentProfileId && localStorage.getItem(`${STORAGE_KEY_MANUAL_GROUP}:${currentProfileId}`)
      const legacyName = currentProfileId && localStorage.getItem(`${STORAGE_KEY_GROUP}:${currentProfileId}`)
      const group = chooseSmartRouteGroup(filteredGroups, manualName, legacyName)
      if (group) {
        newGroup = group.name
        newProxy = group.now || group.all[0] || ''
        newDisplayProxy = proxies.records?.[newProxy] || null
      }
    }

    setState({
      proxyData: {
        groups: filteredGroups,
        records: proxies.records || {},
      },
      selection: {
        group: newGroup,
        proxy: newProxy,
      },
      displayProxy: newDisplayProxy,
    })
  }, [proxies, isGlobalMode, isDirectMode, currentProfileId, manualSelection, matchPolicyName])

  useEffect(() => {
    const groupName = state.selection.group
    if (!groupName || isDirectMode) return

    const notify = () => setDelayVersion((value) => value + 1)
    delayManager.setGroupListener(groupName, notify)

    return () => {
      delayManager.removeGroupListener(groupName)
    }
  }, [isDirectMode, state.selection.group])

  const routeOptions = useMemo<HomeRouteOption[]>(() => {
    // Refresh values read from the external delay cache when a batch finishes.
    void delayVersion
    const sortFromCurrentGroup = (names: string[]) =>
      names.reduce<HomeRouteOption[]>((acc, name) => {
        const normalizedName = normalizePolicyName(name)
        if (
          !normalizedName ||
          isBuiltInProxy(normalizedName, state.proxyData.records[normalizedName]?.type)
        ) {
          return acc
        }

        const record = state.proxyData.records[normalizedName] || null
        const delay =
          record && state.selection.group
            ? delayManager.getDelayFix(record, state.selection.group)
            : -1

        acc.push({
          name: normalizedName,
          record,
          delay,
          source: 'runtime',
          groupName: state.selection.group || undefined,
          type: normalizePolicyName(record?.type) || undefined,
          server: normalizePolicyName(record?.server) || undefined,
          port: typeof record?.port === 'number' ? record.port : undefined,
        })
        return acc
      }, [])

    if (isDirectMode) {
      return []
    }

    if (isGlobalMode && proxies?.global) {
      const options = proxies.global.all
        .filter((p: any) => {
          const name = typeof p === 'string' ? p : p.name
          return name !== 'DIRECT' && name !== 'REJECT'
        })
        .map((p: any) => (typeof p === 'string' ? p : p.name))

      return sortFromCurrentGroup(options)
    }

    const group = state.selection.group
      ? state.proxyData.groups.find((g) => g.name === state.selection.group)
      : null

    if (group) {
      return sortFromCurrentGroup(group.all)
    }

    return []
  }, [
    delayVersion,
    isDirectMode,
    isGlobalMode,
    proxies?.global,
    state.proxyData.groups,
    state.proxyData.records,
    state.selection.group,
  ])

  const currentNode = useMemo(
    () => state.selection.proxy,
    [state.selection.proxy],
  )

  const changeGroup = useCallback(
    (newGroup: string) => {
      if (isGlobalMode || isDirectMode) return

      if (currentProfileId) {
        localStorage.setItem(`${STORAGE_KEY_MANUAL_GROUP}:${currentProfileId}`, newGroup)
      }
      setManualSelection({ profileId: currentProfileId, name: newGroup })
    },
    [isDirectMode, isGlobalMode, currentProfileId],
  )

  const primaryGroup = useMemo(() => {
    if (!state.selection.group) return null
    return (
      state.proxyData.groups.find((group) => group.name === state.selection.group) ||
      (isGlobalMode
        ? {
            name: 'GLOBAL',
            now: state.selection.proxy,
            all: routeOptions.map((item) => item.name),
            type: 'Selector',
          }
        : isDirectMode
          ? { name: 'DIRECT', now: 'DIRECT', all: ['DIRECT'] }
          : null)
    )
  }, [
    isDirectMode,
    isGlobalMode,
    routeOptions,
    state.proxyData.groups,
    state.selection.group,
    state.selection.proxy,
  ])

  const switchRoute = useLockFn(async (item: HomeRouteOption) => {
    if (isDirectMode) return false

    const newProxy = item.name
    const currentGroup = state.selection.group
    const previousProxy = state.selection.proxy

    if (!currentGroup || !await changeProxy(currentGroup, newProxy, previousProxy)) {
      return false
    }

    setState((prev) => ({
      ...prev,
      selection: {
        ...prev.selection,
        proxy: newProxy,
      },
      displayProxy: prev.proxyData.records[newProxy] || null,
    }))

    if (!isGlobalMode && !isDirectMode && currentProfileId) {
      localStorage.setItem(`${STORAGE_KEY_PROXY}:${currentProfileId}`, newProxy)
    }

    return true
  })

  const syncRouteToGlobal = useLockFn(async (routeName?: string) => {
    const targetProxy =
      normalizePolicyName(routeName) ||
      state.selection.proxy ||
      routeOptions[0]?.name ||
      ''

    if (!targetProxy || !await changeProxy(
      'GLOBAL', targetProxy, normalizePolicyName(proxies?.global?.now),
    )) return false

    setState((prev) => ({
      ...prev,
      selection: {
        ...prev.selection,
        group: 'GLOBAL',
        proxy: targetProxy,
      },
      displayProxy: prev.proxyData.records[targetProxy] || null,
    }))

    return true
  })

  const selectDefaultRoute = useLockFn(async () => {
    const firstRoute = routeOptions[0]
    if (!firstRoute) return true
    return switchRoute(firstRoute)
  })

  const checkRouteDelays = useLockFn(async ({ timeout = 10000 } = {}) => {
    const groupName = state.selection.group
    if (!groupName || isDirectMode) return { testedCount: 0, successCount: 0 }

    const names = [...new Set(routeOptions.map(item => item.name))]
    await delayManager.checkListDelay(names, groupName, timeout)
    await refreshProxy()
    setDelayVersion(value => value + 1)
    const successCount = names.filter(name => {
      const delay = delayManager.getDelay(name, groupName)
      return delay > 0 && delay < 100000
    }).length
    return { testedCount: names.length, successCount }

  })

  return {
    changeGroup,
    checkRouteDelays,
    currentNode,
    isLoadingRoutes: isCoreDataPending && !routeOptions.length,
    primaryGroup,
    groupOptions: state.proxyData.groups,
    routeOptions,
    selectedGroupName: state.selection.group,
    selectDefaultRoute,
    syncRouteToGlobal,
    switchRoute,
  }
}
