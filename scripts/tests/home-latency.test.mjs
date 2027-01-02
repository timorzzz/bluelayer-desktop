import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { useLockFn } from 'ahooks'
import * as react from 'react'
import * as jsx from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

import { isBuiltInProxy } from '../../src/utils/bluelayer-diagnostics.ts'
import * as groups from '../../src/utils/home-route-group.ts'

function compile(fileName) {
  return ts.transpileModule(readFileSync(new URL('../../src/' + fileName, import.meta.url), 'utf8'), {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
}
const hook = compile('hooks/use-home-routes.ts')
const home = compile('pages/home.tsx')
const commands = compile('services/cmds.ts')

const selector = (name, ...all) => ({ type: 'Selector', name, all })
const previous = { groups: [selector('旧分组', '旧线路')] }
const fresh = {
  groups: [
    selector('其他流量', 'A'),
    selector('国外流量', 'REJECT', { name: '自定义直连', type: 'Direct', provider: 'ignore' }, 'B', 'B', { name: 'B', provider: 'duplicate' }, { name: 'C', provider: 'only' }),
  ],
  records: { B: { name: 'B', history: [{ delay: 2 }] } },
  global: selector('GLOBAL', 'DIRECT', 'G', { name: 'H', provider: 'global' }),
}

function render({ proxies = previous, mode = 'rule', next = fresh, failed = false, refresh, run, manual } = {}) {
  const calls = []
  const cleanups = []
  const notices = []
  const buttons = {}
  const cache = new Map([['profile/国外流量/C', 87]])
  const scope = { hash: 'profile' }
  const localStorage = {
    getItem: key => key.includes('manual') ? manual ?? null : null,
    setItem: () => {},
  }
  const app = {
    proxies, clashConfig: { mode: 'rule' }, rules: [],
    refreshClashConfig: async () => ({ data: { mode } }),
    refreshProxy: async () => ({ data: next, isError: failed }),
    refreshRules: async () => ({ data: { rules: [{ type: 'MATCH', proxy: '特殊组' }] } }),
  }

  const notice = kind => message => notices.push([kind, message])
  const container = ({ children }) => children
  const empty = () => null
  const modules = {
    react: { ...react, useLayoutEffect: setup => cleanups.push(setup()) },
    'react/jsx-runtime': jsx, ahooks: { useLockFn },
    '@mui/icons-material': new Proxy({}, { get: (_, key) => ['BoltRounded', 'RefreshRounded'].includes(key) ? key : empty }),
    '@mui/material': {
      Box: container, Button: empty, Tooltip: container, Stack: container, Typography: empty,
      IconButton: props => { buttons[props.children.type] = props.onClick; return null },
    },
    '@/components/base': { BasePage: container },
    '@/hooks/use-system-proxy-state': { useSystemProxyState: () => ({}) },
    '@/hooks/use-system-state': { useSystemState: () => ({}) },
    '@/hooks/use-tun-mode': { useTunMode: () => ({}) },
    '@/hooks/use-traffic-data': { useTrafficData: () => ({ response: {} }) },
    '@/hooks/use-profiles': { useProfiles: () => ({ current: { uid: 'managed' } }) },
    '@/hooks/use-proxy-selection': { useProxySelection: () => ({}) },
    '@/hooks/use-verge': { useVerge: () => ({ verge: { default_latency_timeout: 4567 } }) },
    '@/providers/app-data-context': { useAppData: () => app },
    '@/services/api': {}, '@/services/cmds': {},
    '@/services/bluelayer': { useBluelayerState: () => ({}), refreshBluelayerSubscription: refresh },
    '@/services/managed-selection': { MANAGED_PROFILE_ID: 'managed', currentSelectionScope: () => scope },
    '@/services/notice-service': { showNotice: { success: notice('success'), info: notice('info'), error: notice('error') } },
    '@/services/route-latency': { __esModule: true, default: {
      subscribe: () => () => {},
      getDelay: (name, id, group) => cache.get([id, group, name].join('/')) ?? -1,
      run: async (names, id, group, timeout, signal, providers) => {
        calls.push({ names: [...names], id, group, timeout, signal, providers: Array.from(providers, entry => [...entry]) })
        return run ? run(signal) : { testedCount: names.length, successCount: 1 }
      },
    } },
    '@/utils/bluelayer-diagnostics': { isBuiltInProxy },
    '@/utils/home-route-group': groups,
  }
  const load = code => {
    const exports = {}
    runInNewContext(code, { exports, require: key => modules[key], localStorage, AbortController })
    return exports
  }
  const { useHomeRoutes } = load(hook)
  let routes
  modules['@/hooks/use-home-routes'] = { useHomeRoutes: () => (routes = useHomeRoutes()) }
  renderToStaticMarkup(jsx.jsx(load(home).default, {}))
  return { routes, calls, scope, notices, buttons, unmount: () => cleanups.forEach(dispose => dispose?.()) }
}

test('refresh tests the returned selectors, excludes builtins and duplicates, and maps only provider-only members', async () => {
  const { routes, calls, scope } = render()
  assert.equal(routes.selectedGroupName, '旧分组')
  await routes.checkRouteDelays({ refresh: async () => { scope.hash = 'updated' }, timeout: 3100 })
  assert.equal(calls.length, 1)
  const [{ signal, ...call }] = calls
  assert.equal(signal.aborted, false)
  assert.deepEqual(call, { names: ['B', 'C'], group: '国外流量', id: 'updated', timeout: 3100, providers: [['C', 'only']] })
})

test('strict cache works without a top-level record and never falls back to core history', () => {
  const { routes } = render({ proxies: fresh })
  assert.deepEqual(Array.from(routes.routeOptions, r => [r.name, r.delay]), [['B', -1], ['C', 87]])
})

test('fresh mode, MATCH and manual selections follow display precedence', async () => {
  for (const [input, group, names] of [
    [{ mode: 'global' }, 'GLOBAL', ['G', 'H']],
    [{ manual: '其他流量' }, '其他流量', ['A']],
    [{ next: { groups: [selector('其他流量', 'A'), { name: '特殊组', all: ['Z'], type: 'Fallback' }] } }, '特殊组', ['Z']],
  ]) {
    const { routes, calls } = render(input)
    await routes.checkRouteDelays({ refresh: async () => {} })
    assert.equal(calls[0].group, group)
    assert.deepEqual(calls[0].names, names)
  }
})

test('a failed refetch containing cached data cannot launch a stale batch', async () => {
  const { routes, calls } = render({ failed: true, next: previous })
  await assert.rejects(routes.checkRouteDelays({ refresh: async () => {} }), /无法读取最新线路/)
  assert.equal(calls.length, 0)
})

test('both button orders share one lock and only the accepted action notifies', async () => {
  for (const first of ['RefreshRounded', 'BoltRounded']) {
    let release
    const waiting = new Promise(resolve => { release = resolve })
    const refreshing = first === 'RefreshRounded'
    const { buttons, notices, calls } = render({
      refresh: async () => waiting,
      run: async () => { await waiting; return { testedCount: 2, successCount: 1 } },
    })
    buttons[first]()
    buttons[refreshing ? 'BoltRounded' : 'RefreshRounded']()
    await setImmediate()
    assert.equal(calls.length, refreshing ? 0 : 1)
    assert.deepEqual(notices, [])
    release()
    await setImmediate()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].timeout, 4567)
    assert.deepEqual(notices, [['success', (refreshing ? '线路已更新' : '测速完成') + '，1/2 条有响应']])
  }
})

test('changing group, account or leaving discards late results without notices', async () => {
  for (const action of ['group', 'account', 'unmount']) {
    const { buttons, notices, calls, scope, unmount, routes } = render()
    buttons.BoltRounded()
    if (action === 'group') routes.changeGroup('其他流量')
    else if (action === 'account') scope.hash = 'different'
    else unmount()
    await setImmediate()
    if (action !== 'account') assert.equal(calls[0].signal.aborted, true)
    assert.deepEqual(notices, [])
  }
})

test('leaving while the subscription is still loading prevents the test from starting', async () => {
  const { buttons, calls, notices, unmount } = render({ refresh: async () => {} })
  buttons.RefreshRounded()
  unmount()
  await setImmediate()
  assert.deepEqual(calls, [])
  assert.deepEqual(notices, [])
})

test('direct mode and empty snapshots do not invoke a test or report a successful zero count', async () => {
  for (const input of [{ mode: 'direct' }, { next: {} }]) {
    const { buttons, calls, notices } = render({ ...input, refresh: async () => {} })
    buttons.RefreshRounded()
    await setImmediate()
    assert.deepEqual(calls, [])
    assert.deepEqual(notices, [['info', '线路已更新，当前没有可测试的线路']])
  }
})

test('inline routes are measured by provider, ambiguous names stay selectable without borrowing a delay', async () => {
  const reply = {
    proxies: { proxies: {
      '国外流量': selector('国外流量', 'B', 'C', 'D'),
      B: { name: 'B', type: 'Shadowsocks' },
    } },
    providers: { providers: {
      alpha: { vehicleType: 'Inline', proxies: [{ name: 'C' }, { name: 'D' }, { name: 'B' }] },
      beta: { vehicleType: 'File', proxies: [{ name: 'B' }, { name: 'C' }] },
    } },
  }
  const exports = {}
  runInNewContext(commands, {
    exports,
    require: () => ({ invoke: async (_, { kind }) => reply[kind] }),
  })
  const proxies = await exports.calcuProxies()
  assert.deepEqual(Array.from(proxies.ambiguousProviderNames), ['C'])
  const { routes, calls } = render({ proxies })
  assert.deepEqual(Array.from(routes.routeOptions, item => [item.name, item.delay]), [['B', -1], ['C', -1], ['D', -1]])
  await routes.checkRouteDelays()
  assert.deepEqual(calls[0].names, ['B', 'D'])
  assert.deepEqual(calls[0].providers, [['D', 'alpha']])
})
