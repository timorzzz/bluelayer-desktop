import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getAccountPorts, getPortSettings } from '../../src/utils/account-ports.ts'
import { normalizeCoreConfig } from '../../src/utils/core-config.ts'

const saved = {
  verge_mixed_port: 24010,
  verge_port: 24011,
  verge_socks_port: 24012,
  verge_http_enabled: false,
  verge_socks_enabled: false,
  enable_system_proxy: true,
}
const previous = normalizeCoreConfig({
  mode: 'rule', 'mixed-port': 17897, port: 17899, 'socks-port': 17898,
})

test('port settings use isolated defaults unless a live mixed port is available', () => {
  assert.deepEqual(getPortSettings(undefined), {
    mixedPort: 17897,
    socksPort: 17898, socksEnabled: false,
    httpPort: 17899, httpEnabled: false,
    redirPort: 17895, redirEnabled: false,
    tproxyPort: 17896, tproxyEnabled: false,
  })
  assert.equal(getPortSettings({}, 24030).mixedPort, 24030)
  assert.equal(getPortSettings(saved, 17897).mixedPort, 24010)
})

test('explicit legacy port numbers survive a stale snapshot and disabled listeners', () => {
  const settings = {
    verge_mixed_port: 7897,
    verge_socks_port: 7898, verge_socks_enabled: true,
    verge_port: 7899, verge_http_enabled: false,
    verge_redir_port: 7895, verge_redir_enabled: false,
    verge_tproxy_port: 7896, verge_tproxy_enabled: true,
  }
  assert.deepEqual(getPortSettings(settings, previous.mixedPort), {
    mixedPort: 7897,
    socksPort: 7898, socksEnabled: true,
    httpPort: 7899, httpEnabled: false,
    redirPort: 7895, redirEnabled: false,
    tproxyPort: 7896, tproxyEnabled: true,
  })
  assert.deepEqual(getAccountPorts(settings, previous), { http: 7897, socks: 7898 })
})

test('a mixed port change wins over remembered ports and a stale core snapshot', () => {
  for (const enable_system_proxy of [true, false]) {
    const settings = { ...saved, enable_system_proxy }
    assert.deepEqual(getAccountPorts(settings, previous), { http: 24010, socks: 24010 })
    const next = { ...settings, verge_mixed_port: 24020 }
    assert.deepEqual(getAccountPorts(next, previous), { http: 24020, socks: 24020 })
  }
})

test('dedicated HTTP and SOCKS ports follow their own switches independently', () => {
  const both = { ...saved, verge_http_enabled: true, verge_socks_enabled: true }
  const httpOnly = { ...both, verge_socks_enabled: false }
  const socksOnly = { ...both, verge_http_enabled: false }
  assert.deepEqual(getAccountPorts(both, previous), { http: 24011, socks: 24012 })
  assert.deepEqual(getAccountPorts(httpOnly, previous), { http: 24011, socks: 24010 })
  assert.deepEqual(getAccountPorts(socksOnly, previous), { http: 24010, socks: 24012 })
  assert.deepEqual(getAccountPorts(saved, previous), { http: 24010, socks: 24010 })
})

test('use runtime ports while loading and treat missing switches as off once settings arrive', () => {
  assert.deepEqual(getAccountPorts(undefined, previous), { http: 17899, socks: 17898 })
  assert.deepEqual(getAccountPorts({}, previous), { http: 17897, socks: 17897 })
  assert.deepEqual(getAccountPorts({ verge_socks_enabled: true }, previous), {
    http: 17897, socks: 17898,
  })
  assert.deepEqual(getAccountPorts(saved), { http: 24010, socks: 24010 })
})

test('invalid port numbers and disabled listeners are never advertised', () => {
  const core = { mixedPort: 24030, port: 0, socksPort: 0 }
  assert.deepEqual(getAccountPorts(undefined, core), { http: 24030, socks: 24030 })
  const invalid = {
    ...saved, verge_http_enabled: true, verge_port: 0,
    verge_socks_enabled: true, verge_socks_port: 65536,
  }
  assert.deepEqual(getAccountPorts(invalid, previous), { http: 24010, socks: 24010 })
  assert.deepEqual(getAccountPorts({ ...saved, verge_mixed_port: 0 }), {
    http: undefined, socks: undefined,
  })
})
