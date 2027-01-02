import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const code = ts.transpileModule(
  readFileSync(new URL('../../src/services/route-latency.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText

// Execute the real queue and cache. Only the native probe and clock are simulated.
function setup(probe, requestAnimationFrame) {
  const calls = []
  const exports = {}
  let now = Date.now()
  runInNewContext(code, {
    exports,
    require(id) {
      assert.equal(id, '@tauri-apps/api/core')
      return {
        async invoke(command, args) {
          calls.push({ command, ...args })
          return probe(args)
        },
      }
    },
    Date: class extends Date { static now() { return now } },
    AbortController,
    queueMicrotask,
    requestAnimationFrame,
  })
  const service = exports.default
  const run = (names, { scope = 'account', group = 'group', signal = new AbortController().signal, providers } = {}) =>
    service.run(names, scope, group, 3500, signal, providers)
  const delay = (name, scope = 'account', group = 'group') => service.getDelay(name, scope, group)
  return { service, run, delay, calls, advance: ms => { now += ms } }
}

test('each unique route probes Cloudflare then Google, carrying its provider and timeout', async () => {
  const name = '🇯🇵 JP / 01 + ?'
  const { run, calls, delay } = setup(({ target }) => target === 'cloudflare' ? 41 : 17)
  const result = await run([name, '', name, '   '], { providers: new Map([[name, 'provider / A']]) })
  assert.deepEqual({ ...result }, { testedCount: 1, successCount: 1 })
  assert.equal(delay(name), 17)
  assert.deepEqual(calls, ['cloudflare', 'google'].map(target => ({
    command: 'test_bluelayer_route_delay', name, provider: 'provider / A', target, timeoutMs: 3500,
  })))
})

test('only the first failed target is retried once and the fastest valid sample survives', async () => {
  const error = new Error('IPC unavailable')
  for (const [samples, retry, expected] of [
    [[18, 80], null, 18],
    [[error, 70, 24], 'cloudflare', 24],
    [[51, 0, 65], 'google', 51],
    [[36, error, error], 'google', 36],
    [[0, error, 52], 'cloudflare', 52],
    [[0, 0, error], 'cloudflare', 0],
    [[-1, NaN, Infinity], 'cloudflare', 0],
  ]) {
    const { run, delay, calls } = setup(() => {
      const sample = samples.shift()
      if (sample instanceof Error) throw sample
      return sample
    })
    const result = await run(['route'])
    assert.deepEqual(calls.map(call => call.target), ['cloudflare', 'google', retry].filter(Boolean))
    assert.ok(calls.every(call => call.provider === null))
    assert.equal(delay('route'), expected)
    assert.deepEqual({ ...result }, { testedCount: 1, successCount: expected ? 1 : 0 })
  }
})

test('45 routes use ten slots, serial samples per route and no waits for animation or jitter', async () => {
  const names = Array.from({ length: 45 }, (_, i) => String(i))
  const busy = new Set()
  const gate = Promise.withResolvers()
  const frames = []
  const updates = []
  let peak = 0
  let overlap = false
  const { run, delay, calls, service } = setup(async ({ name }) => {
    if (busy.has(name)) overlap = true
    busy.add(name)
    peak = Math.max(peak, busy.size)
    await gate.promise
    busy.delete(name)
    if (Number(name) % 3 === 0) throw new Error('timeout')
    return 42
  }, callback => frames.push(callback))
  service.subscribe('account', 'group', () => updates.push(delay('1')))
  const pending = run(names)
  await flush()
  assert.equal(calls.length, 10)
  assert.ok(names.every(name => delay(name) === -2))
  gate.resolve()
  // All native results can now settle without advancing the clock or rendering a frame.
  const result = await pending
  assert.equal(peak, 10)
  assert.equal(overlap, false)
  assert.equal(calls.length, 30 * 2 + 15 * 3)
  assert.deepEqual({ ...result }, { testedCount: 45, successCount: 30 })
  for (const name of names) assert.equal(delay(name), Number(name) % 3 === 0 ? 0 : 42)
  assert.deepEqual(updates, [])
  assert.equal(frames.length, 1)
  frames[0]()
  assert.deepEqual(updates, [42])
})

test('subscribers see pending and final values only for their own scope and group', async () => {
  const gate = Promise.withResolvers()
  const { service, run, delay } = setup(() => gate.promise)
  const seen = []
  const other = []
  const unsubscribe = service.subscribe('account', 'group', () => seen.push(delay('A')))
  service.subscribe('other', 'group', () => other.push('other'))
  service.subscribe('account', 'different', () => other.push('different'))
  assert.equal(delay('A'), -1)
  const pending = run(['A'])
  await flush()
  assert.equal(seen.at(-1), -2)
  gate.resolve(20)
  await pending
  await flush()
  assert.equal(seen.at(-1), 20)
  unsubscribe()
  const count = seen.length
  await run(['B'])
  await flush()
  assert.equal(seen.length, count)
  assert.deepEqual(other, [])
})

test('cache isolates names, profiles and groups, expires after 30 minutes and resets on logout', async () => {
  let value = 30
  const { run, service, delay, advance } = setup(() => value)
  await run(['A'])
  assert.equal(delay('B'), -1)
  assert.equal(delay('A', 'other'), -1)
  assert.equal(delay('A', 'account', 'other'), -1)
  value = 12
  await run(['A'], { scope: 'other' })
  await run(['A'], { group: 'other' })
  advance(30 * 60 * 1000 - 1)
  assert.equal(delay('A'), 30)
  assert.equal(delay('A', 'other'), 12)
  assert.equal(delay('A', 'account', 'other'), 12)
  advance(1)
  assert.equal(delay('A'), -1)
  await run(['A'])
  assert.equal(delay('A'), 12)
  service.reset()
  assert.equal(delay('A'), -1)
})

for (const reason of ['abort', 'reset']) {
  test(`${reason} prevents late native replies from overwriting a replacement batch`, async () => {
    const first = Promise.withResolvers()
    const controller = new AbortController()
    const { run, service, delay, calls } = setup(() => calls.length === 1 ? first.promise : 77)
    const pending = run(['A'], { signal: controller.signal })
    await flush()
    assert.equal(calls.length, 1)
    if (reason === 'abort') controller.abort()
    else service.reset()
    await run(['A'])
    first.resolve(1)
    assert.equal(await pending, null)
    assert.equal(delay('A'), 77)
    assert.equal(calls.length, 3)
  })
}

test('already cancelled work issues no probes or pending markers', async () => {
  const { run, delay, calls } = setup(() => 12)
  assert.equal(await run(['A'], { signal: AbortSignal.abort() }), null)
  assert.equal(calls.length, 0)
  assert.equal(delay('A'), -1)
})

test('cancelling a full queue clears pending routes and skips retries and unclaimed names', async () => {
  const controller = new AbortController()
  const gate = Promise.withResolvers()
  const { run, delay, calls } = setup(() => gate.promise)
  const names = Array.from({ length: 12 }, (_, i) => String(i))
  const pending = run(names, { signal: controller.signal })
  await flush()
  assert.equal(calls.length, 10)
  controller.abort()
  gate.resolve(0)
  assert.equal(await pending, null)
  assert.equal(calls.length, 10)
  assert.ok(names.every(name => delay(name) === -1))
})
