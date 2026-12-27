// Use only on a disposable Windows runner. No account, external nodes or default routes.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

assert.equal(process.platform, 'win32')
assert.equal(process.env.BLUELAYER_TUN_TEST_RUNNER, 'github-hosted')
const ps = command => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
  { encoding: 'utf8', timeout: 20000 }).trim()
const admin = ps('([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)')
assert.equal(admin, 'True')
const fixture = (device, enabled) => JSON.stringify({
  mode: 'rule', 'mixed-port': 7897, 'allow-lan': false, 'log-level': 'info',
  dns: { enable: true, 'enhanced-mode': 'fake-ip', 'fake-ip-range': '198.18.0.1/16', nameserver: ['127.0.0.1:65534'] },
  profile: { 'store-selected': false }, rules: ['MATCH,REJECT'],
  tun: {
    enable: enabled, stack: 'gvisor', device, 'auto-route': true, 'strict-route': false,
    'auto-detect-interface': true, 'dns-hijack': ['any:53'], 'route-address': ['198.19.255.252/30'],
  },
})

function ipc(socketPath, payload) {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath, agent: false, method: payload ? 'PUT' : 'GET',
      path: payload ? '/configs?force=true' : '/configs',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(payload ? 65000 : 2000),
    }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, body }))
    })
    req.on('error', reject)
    req.end(payload ? JSON.stringify({ payload }) : undefined)
  })
}

async function verify(name, device) {
  const binary = resolve('original', name + '.exe')
  const dir = await mkdtemp(join(tmpdir(), 'bl-tun-'))
  const socket = '\\\\.\\pipe\\bl-tun-' + process.pid + '-' + device
  console.log(name, execFileSync(binary, ['-v'], { encoding: 'utf8' }).split('\n')[0])
  const proc = spawn(binary, ['-d', dir, '-f', '-', '-ext-ctl-pipe', socket], {
    cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const closed = once(proc, 'close')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', chunk => {
      // This is a temporary synthetic profile, never the desktop log stream.
      for (const line of chunk.toString().split('\n')) {
        if (/tun|adapter|error|fatal/i.test(line)) console.log(name, line.slice(0, 250))
      }
    })
  }
  try {
    proc.stdin.end(fixture(device, false))
    const deadline = Date.now() + 20000
    while ((await ipc(socket).catch(() => null))?.status !== 200) {
      assert(Date.now() < deadline && proc.exitCode === null, 'Controller unavailable')
      await sleep(150)
    }
    for (const enabled of [true, false, true, false]) {
      const start = Date.now()
      const response = await ipc(socket, fixture(device, enabled))
      console.log(name, 'PUT tun=' + enabled, 'status=' + response.status, 'ms=' + (Date.now() - start))
      assert.equal(response.status, 204)
      const config = JSON.parse((await ipc(socket)).body)
      assert.equal(config.tun.enable, enabled)
      assert.equal(config['mixed-port'], 7897)
      if (enabled) {
        const status = ps("Get-NetAdapter -Name '" + device + "' -ErrorAction Stop | Select-Object -ExpandProperty Status")
        assert.equal(status, 'Up')
      }
    }
    console.log('PASS', name, 'two Windows TUN cycles, adapter and mixed port')
  } finally {
    proc.kill()
    await closed
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}

for (const [name, device] of [['bluelayer-mihomo', 'BlTunStable'], ['bluelayer-mihomo-alpha', 'BlTunAlpha']]) {
  try { await verify(name, device) } catch (error) { console.error(name, error); process.exitCode = 1 }
}
