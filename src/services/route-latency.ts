import { invoke } from '@tauri-apps/api/core'

const TARGETS = ['cloudflare', 'google'] as const
type Target = (typeof TARGETS)[number]
const MAX_WORKERS = 10
const TTL = 30 * 60 * 1000
type Result = { testedCount: number; successCount: number }
type Batch = { key: string; pending: Set<string>; cancel: () => void }
let active: Batch | null = null

// Strict samples never fall back to generic Mihomo history or the legacy cache.
const cache = new Map<string, Map<string, { value: number; expires: number }>>()
const listeners = new Map<string, Set<() => void>>()
const groupKey = (scope: string, group: string) => JSON.stringify([scope, group, TARGETS])
const scheduled = new Set<string>()

function notify(key: string) {
  if (!listeners.has(key) || scheduled.has(key)) return
  scheduled.add(key)
  const update = () => {
    scheduled.delete(key)
    listeners.get(key)?.forEach(listener => listener())
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(update)
  else queueMicrotask(update)
}

function subscribe(scope: string, group: string, listener: () => void) {
  const key = groupKey(scope, group)
  const callbacks = listeners.get(key) ?? new Set()
  callbacks.add(listener)
  listeners.set(key, callbacks)
  return () => {
    callbacks.delete(listener)
    if (!callbacks.size) listeners.delete(key)
  }
}

function getDelay(name: string, scope: string, group: string) {
  const key = groupKey(scope, group)
  if (active?.key === key && active.pending.has(name)) return -2
  const entry = cache.get(key)?.get(name)
  return entry && Date.now() < entry.expires ? entry.value : -1
}

function reset() {
  active?.cancel()
  cache.clear()
  listeners.forEach((_, key) => notify(key))
}

async function sample(name: string, provider: string | null, target: Target, timeoutMs: number) {
  try {
    const ms = await invoke<number>('test_bluelayer_route_delay', { name, provider, target, timeoutMs })
    return Number.isInteger(ms) && ms > 0 && ms <= 32767 ? ms : 0
  } catch {
    return 0
  }
}

async function run(
  names: string[],
  scope: string,
  group: string,
  timeout: number,
  signal: AbortSignal,
  providers?: ReadonlyMap<string, string>,
): Promise<Result | null> {
  if (signal.aborted) return null
  active?.cancel()
  const key = groupKey(scope, group)
  const routes = [...new Set(names.filter(name => name.trim().length > 0))]
  const timeoutMs = Number.isFinite(timeout) && timeout >= 1 ? Math.min(Math.floor(timeout), 32767) : 10000
  const results = cache.get(key) ?? new Map()
  cache.set(key, results)
  let release: () => void
  const cancelled = new Promise<null>(resolve => { release = () => resolve(null) })
  const batch: Batch = {
    key,
    pending: new Set(routes),
    cancel() {
      if (active !== batch) return
      active = null
      release()
      notify(key)
    },
  }
  active = batch
  signal.addEventListener('abort', batch.cancel, { once: true })
  notify(key)
  let cursor = 0
  let successCount = 0

  async function worker() {
    while (active === batch && cursor < routes.length) {
      const name = routes[cursor++]
      const provider = providers?.get(name) ?? null
      const targets: Target[] = [...TARGETS]
      let best = 0
      for (const target of targets) {
        const delay = await sample(name, provider, target, timeoutMs)
        if (active !== batch) return
        if (delay) best = best ? Math.min(best, delay) : delay
        // Append at most one retry, after both primary samples.
        else if (targets.length === TARGETS.length) targets.push(target)
      }
      if (best) successCount++
      results.set(name, { value: best, expires: Date.now() + TTL })
      batch.pending.delete(name)
      notify(key)
    }
  }

  try {
    const workers = Array.from({ length: Math.min(routes.length, MAX_WORKERS) }, worker)
    await Promise.race([Promise.all(workers), cancelled])
    return active === batch ? { testedCount: routes.length, successCount } : null
  } finally {
    signal.removeEventListener('abort', batch.cancel)
    if (active === batch) active = null
    notify(key)
  }
}

export default { getDelay, subscribe, reset, run }
