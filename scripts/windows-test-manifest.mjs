// Cargo's --lib test harness can link Tauri's dialogs without inheriting the
// application manifest. Only the current, freshly linked test binary is eligible.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

assert.equal(process.platform, 'win32')
// Cargo calls this runner after its final link, including any Tauri-triggered rebuild.
const [program, ...testArgs] = process.argv.slice(2)
const exe = realpathSync(program)
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const target = resolve(root, process.env.CARGO_TARGET_DIR || 'target')
assert.equal(dirname(exe).toLowerCase(), realpathSync(join(target, 'x86_64-pc-windows-msvc/debug/deps')).toLowerCase())
assert.match(basename(exe), /^app_lib-[a-f0-9]+\.exe$/i)

function probe() {
  const result = spawnSync(exe, ['--list'], { timeout: 30000, windowsHide: true, encoding: 'utf8' })
  if (result.error) throw result.error
  assert.equal(typeof result.status, 'number')
  if (result.status === 0) assert.match(result.stdout, /feat::clash_mode::tests::/)
  return result.status >>> 0
}
const status = probe()
if (status === 0) {
  console.log('Desktop library test harness already starts')
} else {
  assert.equal(status, 0xc0000139, 'Unexpected desktop test loader error 0x' + status.toString(16))
  const version = readFileSync(join(root, 'Cargo.lock'), 'utf8').match(/name = "tauri-build"\s+version = "([^"]+)"/)?.[1]
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const registry = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'registry', 'src')
  const manifest = readdirSync(registry).map(dir =>
    join(registry, dir, 'tauri-build-' + version, 'src', 'windows-app-manifest.xml')
  ).find(path => existsSync(path))
  assert(manifest, 'Missing locked Tauri application manifest')
  assert.match(readFileSync(manifest, 'utf8'), /Microsoft\.Windows\.Common-Controls/)
  const kit = join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin')
  const mt = readdirSync(kit).filter(folder => /^10\.0\.\d+\.\d+$/.test(folder))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map(folder => join(kit, folder, 'x64', 'mt.exe')).find(path => existsSync(path))
  assert(mt, 'Missing Windows SDK manifest tool')
  console.log('Test loader 0xc0000139. Applying the locked Tauri Common-Controls v6 manifest to the test harness.')
  execFileSync(mt, ['-nologo', '-manifest', manifest, '-outputresource:' + exe + ';#1'], { stdio: 'inherit' })
  assert.equal(probe(), 0, 'Test harness still fails to start with the application manifest')
  console.log('Windows test harness started with Common-Controls v6')
}
const run = spawnSync(exe, testArgs, { stdio: 'inherit', windowsHide: true })
if (run.error) throw run.error
process.exitCode = run.status === 0 ? 0 : 1
