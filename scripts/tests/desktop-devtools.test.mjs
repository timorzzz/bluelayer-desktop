import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { disableWebViewShortcuts } from '../../src/utils/disable-webview-shortcuts.ts'

const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const json = path => JSON.parse(source('src-tauri/' + path))

test('all desktop configurations disable inspection and deny the built-in toggle', () => {
  const base = json('tauri.conf.json')
  const acl = json('capabilities/migrated.json')
  assert.ok(acl.windows.includes('main'))
  assert.ok(acl.permissions.includes('core:webview:deny-internal-toggle-devtools'))
  for (const name of ['tauri.conf.json', 'tauri.windows.conf.json', 'tauri.linux.conf.json', 'tauri.macos.conf.json']) {
    const { app } = json(name)
    const windows = app.windows ?? base.app.windows
    assert.ok(windows.some(w => w.label === 'main'), name)
    for (const w of windows) assert.equal(w.devtools, false, name + ' / ' + w.label)
    const capabilities = app.security?.capabilities ?? base.app.security.capabilities
    assert.ok(capabilities.includes(acl.identifier), name)
  }
})

test('recreated, external and update windows disable inspection without a custom IPC opener', () => {
  for (const path of ['utils/resolve/window.rs', 'cmd/panel.rs', 'core/updater.rs']) {
    const builders = source('src-tauri/src/' + path).split('WebviewWindowBuilder::new(').slice(1)
    assert.ok(builders.length, path)
    for (const builder of builders) {
      assert.match(builder.split(/;|\.build\(/, 1)[0], /\.devtools\(false\)/, path)
    }
  }
  for (const path of ['src-tauri/src/cmd/app.rs', 'src-tauri/src/lib.rs', 'src/services/cmds.ts']) {
    assert.doesNotMatch(source(path), /open_devtools|openDevTools/, path)
  }
})

function press(target, key, modifiers = {}) {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key }, modifiers)
  target.dispatchEvent(event)
  return event.defaultPrevented
}

test('F12 and inspector shortcuts cannot reach the WebView toggle listener', () => {
  const target = new EventTarget()
  const cleanup = disableWebViewShortcuts(target)
  let forwarded = 0
  target.addEventListener('keydown', () => { forwarded++ })
  assert.ok(press(target, 'F12'))
  assert.ok(press(target, 'Unidentified', { code: 'F12' }))
  for (const key of ['I', 'J', 'C']) {
    assert.ok(press(target, key, { ctrlKey: true, shiftKey: true }))
    assert.ok(press(target, 'Dead', { code: 'Key' + key, metaKey: true, altKey: true }))
  }
  assert.equal(forwarded, 0)
  cleanup()
  assert.equal(press(target, 'F12'), false)
  assert.equal(forwarded, 1)
})

test('editing, typing and existing navigation shortcut behavior are preserved', () => {
  const target = new EventTarget()
  const cleanup = disableWebViewShortcuts(target)
  for (const key of ['a', 'c', 'v', 'x', 'z', 'i']) {
    assert.equal(press(target, key, { ctrlKey: true }), false)
    assert.equal(press(target, key, { metaKey: true }), false)
  }
  assert.equal(press(target, 'C', { ctrlKey: true, altKey: true, shiftKey: true, code: 'KeyC' }), false)
  assert.equal(press(target, 'Enter'), false)
  assert.equal(press(target, 'F5'), true)
  assert.equal(press(target, 'ArrowLeft', { altKey: true }), true)
  cleanup()
  assert.equal(press(target, 'F5'), false)
})
