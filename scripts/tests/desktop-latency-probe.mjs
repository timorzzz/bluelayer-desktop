// Exercise the same local controller API used by the home page. The synthetic
// selector has a single DIRECT member, connecting only to a loopback fixture.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const windows = process.platform === 'win32'
const hits = []
const server = createServer((req, res) => {
  const path = req.url
  const ordinal = hits.push(req.method + ' ' + path)
  const status = Number(path.slice(1))
  const ms = status === 408 ? 1200 : ordinal === 1 ? 160 : 25
  setTimeout(() => {
    if (res.destroyed) return
    if (status === 302) res.setHeader('Location', '/204')
    res.writeHead(status)
    res.end()
  }, ms)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const local = 'http://127.0.0.1:' + server.address().port

function ipc(socketPath, path) {
  return new Promise((resolve, reject) => {
    const req = request({socketPath, path, agent: false, signal: AbortSignal.timeout(5000)}, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

async function check(name, unified) {
  const root = await mkdtemp(join(tmpdir(), 'bl-delay-'))
  const socket = windows ? '\\\\.\\pipe\\bl-delay-' + process.pid + '-' + Date.now() : join(root, 'd.sock')
  const file = resolve('cores', name + (windows ? '.exe' : ''))
  const child = spawn(file, ['-d', root, '-f', '-', windows ? '-ext-ctl-pipe' : '-ext-ctl-unix', socket],
    { cwd: root, windowsHide: true, stdio: ['pipe','ignore','ignore'] })
  const closed = once(child, 'close').catch(() => {})
  try {
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify({
      'unified-delay': unified, 'allow-lan': false, 'log-level': 'warning',
      dns: { enable: false }, profile: { 'store-selected': false },
      'proxy-groups': [{ name: 'fixture', type: 'select', proxies: ['DIRECT'] }],
      rules: ['MATCH,DIRECT'],
    }))
    const until = Date.now() + 15000
    let version
    do {
      assert.equal(child.exitCode, null, name + ' stopped during startup')
      assert.ok(Date.now() < until, 'controller unavailable')
      await sleep(75)
      version = await ipc(socket, '/version').catch(() => null)
    } while (version?.status !== 200)
    console.log('CORE', name, JSON.parse(version.body).version, 'unified-delay', unified)
    for (const status of [204, 500, 302, 408]) {
      hits.length = 0
      const timeout = status === 408 ? 250 : 10000
      const q = new URLSearchParams({ url: local + '/' + status, timeout: String(timeout) })
      const start = Date.now()
      const r = await ipc(socket, '/proxies/fixture/delay?' + q)
      console.log('RESULT', name, unified, status, hits.join(','), 'controller', r.status,
        'wall', Date.now()-start, 'delay', JSON.parse(r.body).delay ?? '-')
      assert.deepEqual(hits, Array(unified && status !== 408 ? 2 : 1).fill('HEAD /' + status))
      assert.equal(r.status, status === 408 ? 504 : 200)
      if (status !== 408) assert.ok(JSON.parse(r.body).delay > 0)
    }
  } finally {
    if (child.exitCode === null) child.kill()
    await closed
    await rm(root, {recursive:true, force:true, maxRetries:3})
  }
}

try {
  for (const name of ['bluelayer-mihomo','bluelayer-mihomo-alpha']) {
    for (const enabled of [false,true]) await check(name, enabled)
  }
} finally {
  server.closeAllConnections()
  server.close()
}
