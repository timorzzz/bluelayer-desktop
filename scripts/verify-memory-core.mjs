// Exercise both shipped cores with synthetic, loopback-only input. No user files.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const target = process.argv[2]
assert.match(target, /^(x86_64-pc-windows-msvc|x86_64-unknown-linux-gnu|aarch64-apple-darwin|x86_64-apple-darwin)$/)
const windows = process.platform === 'win32'
const sidecar = fileURLToPath(new URL('../src-tauri/sidecar/', import.meta.url))
const fixture = (name) => `mode: rule
log-level: warning
allow-lan: false
dns: {enable: false}
profile: {store-selected: false}
proxies:
  - {name: ${name}, type: socks5, server: 127.0.0.1, port: 65534}
rules: ["MATCH,DIRECT"]
`

function ipc(socketPath, payload) {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath, agent: false,
      path: payload ? '/configs?force=true' : '/proxies',
      method: payload ? 'PUT' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
    }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (data) => { text += data })
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, text }))
    })
    req.on('error', reject)
    req.end(payload ? JSON.stringify({ payload }) : undefined)
  })
}

async function verify(name) {
  const binary = join(sidecar, name + '-' + target + (windows ? '.exe' : ''))
  const directory = await mkdtemp(join(tmpdir(), 'bl-memory-'))
  const socket = windows ? `\\\\.\\pipe\\bl-memory-${process.pid}-${name}` : join(directory, 'm.sock')
  const args = ['-d', directory, '-f', '-']
  const initial = fixture('memory-initial')
  const invalid = 'proxies: ['
  let child, closed
  try {
    for (const [input, expected] of [[initial, 0], [invalid, 1]]) {
      const result = spawnSync(binary, ['-t', ...args], {
        input, cwd: directory, windowsHide: true, timeout: 15000,
      })
      if (result.error) throw result.error
      assert.equal(result.status, expected, name + ' stdin validation')
    }
    child = spawn(binary, [...args, windows ? '-ext-ctl-pipe' : '-ext-ctl-unix', socket],
      { cwd: directory, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    closed = once(child, 'close').catch(() => {})
    child.stdin.on('error', () => {})
    child.stdin.end(initial)
    const proxies = async () => {
      const res = await ipc(socket)
      assert.equal(res.status, 200)
      return JSON.parse(res.text).proxies
    }
    const end = Date.now() + 20000
    while (true) {
      assert.equal(child.exitCode, null, name + ' exited at startup')
      if ((await proxies().catch(() => null))?.['memory-initial']) break
      assert(Date.now() < end, name + ' IPC startup timed out')
      await sleep(100)
    }
    assert.equal((await ipc(socket, fixture('memory-updated'))).status, 204)
    const current = await proxies()
    assert(current['memory-updated'] && !current['memory-initial'], 'Hot reload did not apply')
    assert.equal((await ipc(socket, invalid)).status, 400)
    assert((await proxies())['memory-updated'], 'Invalid reload displaced the last valid configuration')
    child.kill()
    await closed
    const files = await readdir(directory, { recursive: true })
    assert(!files.some(file => /\.ya?ml$/i.test(file)), 'Unexpected YAML in core working directory')
    console.log(name + ': stdin validation/startup, IPC reload and rejection, no YAML files')
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
    await closed
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}

for (const name of ['bluelayer-mihomo', 'bluelayer-mihomo-alpha']) await verify(name)
