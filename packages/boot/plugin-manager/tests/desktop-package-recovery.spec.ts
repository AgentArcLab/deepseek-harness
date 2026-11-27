/** Exercise Desktop profile recovery and the next package mutation with real pnpm. */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { initProfile, readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { prepareDesktopProfilePackages, runPluginCommand, type PackageOperationOptions } from '../src/operations.ts'
import { profilePackageIssue } from '../src/profile-package-recovery.ts'

const execute = promisify(execFile)
const pnpm = fileURLToPath(new URL('../../../../apps/desktop/node_modules/pnpm/bin/pnpm.mjs', import.meta.url))
const core = '@deepseek-ai/dsh-llm'

function readModules(path: string): { packageManager: string; storeDir: string; virtualStoreDir?: string } {
  return JSON.parse(readFileSync(path, 'utf8')) as { packageManager: string; storeDir: string; virtualStoreDir?: string }
}

async function profile() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-pnpm-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const dir = join(root, 'profile with spaces')
  initProfile(dir, ['studio-bundle'])
  const installAnchor = join(root, 'package.json')
  writeFileSync(installAnchor, '{}\n')
  const env = { pnpm_config_store_dir: join(root, 'store'), pnpm_config_pm_on_fail: 'ignore' }
  for (const [folder, name] of [['core', core], ['addon', 'studio-test-addon']] as const) {
    const path = join(dir, folder)
    mkdirSync(join(path, 'lib'), { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'lib/index.js' }))
    writeFileSync(join(path, 'lib', 'index.js'), 'module.exports = {}\n')
  }
  const manifestPath = join(dir, 'package.json')
  const manifest = readProfileManifest('test', dir)
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, dependencies: { [core]: 'file:./core' } }))
  await execute(process.execPath, [pnpm, 'install', '--offline', '--ignore-scripts'], { cwd: dir, env: { ...process.env, ...env } })
  const modules = join(dir, 'node_modules')
  const metadataPath = join(modules, '.modules.yaml')
  const metadata = readModules(metadataPath)
  const coreEntry = join(modules, core, 'lib', 'index.js')
  const packageManager = { command: process.execPath, args: [pnpm], env, repairProfile: true as const }
  const mutate = (args: string[], overrides: Partial<PackageOperationOptions> = {}) =>
    runPluginCommand({ dir, profile: 'desktop', cwd: dir, installAnchor }, args, {
      ...packageManager, execution: 'service', activateNewBundles: false, outputBytes: 8192, idleTimeoutMs: 10_000, ...overrides,
    })
  const mismatch = (version = 'pnpm@10.33.2') => {
    writeFileSync(metadataPath, JSON.stringify({ ...metadata, packageManager: version, storeDir: join(root, 'old-store') }))
  }
  return { dir, modules, manifestPath, metadata, metadataPath, coreEntry, packageManager, mutate, mismatch }
}

it('repairs a previous pnpm major before installing and removing a plugin', async () => {
  const p = await profile()
  const patch = join(p.dir, 'cordis.patch.yml')
  writeFileSync(patch, '# preserve this setting\n[]\n')
  p.mismatch()

  const installed = await p.mutate(['add', 'file:./addon', '--offline', '--ignore-scripts'])
  expect(installed.exitCode, installed.output).toBe(0)
  expect(readModules(p.metadataPath)).toMatchObject({
    packageManager: p.metadata.packageManager, storeDir: p.metadata.storeDir,
  })
  expect(existsSync(join(p.modules, 'studio-test-addon', 'package.json'))).toBe(true)
  expect(existsSync(p.coreEntry)).toBe(true)
  const removed = await p.mutate(['remove', 'studio-test-addon'])
  expect(removed.exitCode, removed.output).toBe(0)
  expect(existsSync(join(p.modules, 'studio-test-addon'))).toBe(false)
  expect(readFileSync(patch, 'utf8')).toBe('# preserve this setting\n[]\n')
  expect(readProfileManifest('test', p.dir).dsh?.profile?.bundles).toEqual(['studio-bundle'])
}, 20_000)

it('does not run the requested mutation or lose dependencies when the lockfile is stale', async () => {
  const p = await profile()
  p.mismatch()
  const lockPath = join(p.dir, 'pnpm-lock.yaml')
  const lock = readFileSync(lockPath)
  const manifest = readProfileManifest('test', p.dir)
  const updated = JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, missing: 'file:./missing' } })
  writeFileSync(p.manifestPath, updated)

  let unloaded = false
  const removed = await p.mutate(['remove', core], { beforeRun: async () => { unloaded = true } })
  expect(removed.exitCode).toBe(1)
  expect(removed.output).toContain('profile dependency repair')
  expect(readFileSync(p.manifestPath, 'utf8')).toBe(updated)
  expect(readFileSync(lockPath)).toEqual(lock)
  expect(readFileSync(p.coreEntry, 'utf8')).toBe('module.exports = {}\n')
  expect(readModules(p.metadataPath).packageManager).toBe('pnpm@10.33.2')
  expect(unloaded).toBe(false)
}, 20_000)

it('recovers an interrupted startup repair and migrates a different store in the same major', async () => {
  const p = await profile()
  const lock = readFileSync(join(p.dir, 'pnpm-lock.yaml'))
  const manifest = readFileSync(p.manifestPath)
  p.mismatch(p.metadata.packageManager)
  const pending = join(p.dir, '.plugin-manager', 'pnpm-recovery-pending')
  mkdirSync(pending, { recursive: true })
  renameSync(p.modules, join(pending, 'node_modules'))
  mkdirSync(p.modules) // The prior installer stopped after creating its replacement.

  await prepareDesktopProfilePackages(p.dir, p.packageManager)
  expect(existsSync(p.coreEntry)).toBe(true)
  expect(existsSync(pending)).toBe(false)
  expect(readModules(p.metadataPath).storeDir).toBe(p.metadata.storeDir)
  expect(readFileSync(join(p.dir, 'pnpm-lock.yaml'))).toEqual(lock)
  expect(readFileSync(p.manifestPath)).toEqual(manifest)
  const log = join(p.dir, '.plugin-manager', 'profile-recovery.log')
  const receipt = readFileSync(log, 'utf8')
  expect(receipt).toContain('interrupted repair')
  await prepareDesktopProfilePackages(p.dir, p.packageManager)
  expect(readFileSync(log, 'utf8')).toBe(receipt)
}, 20_000)

it('isolates only empty undeclared shadows of bundled core packages if a locked rebuild cannot run', async () => {
  const p = await profile()
  const manifest = readProfileManifest('test', p.dir)
  const updated = JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, missing: 'file:./missing' } })
  writeFileSync(p.manifestPath, updated)
  const runtimeModules = join(p.dir, 'bundled', 'node_modules')
  const shadows = ['dsh-session', 'dsh-tools', 'dsh-subagent']
  for (const name of shadows) mkdirSync(join(p.modules, '@deepseek-ai', name))
  for (const name of ['dsh-session', 'dsh-tools']) {
    const pkg = join(runtimeModules, '@deepseek-ai', name)
    mkdirSync(pkg, { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}` }))
  }
  writeFileSync(join(p.modules, '@deepseek-ai', 'dsh-tools', 'keep'), 'local files')

  await prepareDesktopProfilePackages(p.dir, p.packageManager, runtimeModules)

  expect(existsSync(join(p.modules, '@deepseek-ai', 'dsh-session'))).toBe(false)
  expect(existsSync(join(p.modules, '@deepseek-ai', 'dsh-subagent'))).toBe(true)
  expect(readFileSync(join(p.modules, '@deepseek-ai', 'dsh-tools', 'keep'), 'utf8')).toBe('local files')
  expect(readFileSync(p.manifestPath, 'utf8')).toBe(updated)
  expect(existsSync(p.coreEntry)).toBe(true)
}, 20_000)

it('rejects an install that exits zero after breaking a core package and restores the prior dependencies', async () => {
  const p = await profile()
  const manifest = readFileSync(p.manifestPath)
  const lockPath = join(p.dir, 'pnpm-lock.yaml')
  const lock = readFileSync(lockPath)
  const runner = join(p.dir, 'pnpm-with-damage.mjs')
  writeFileSync(runner, `
    import { spawnSync } from 'node:child_process'
    import { unlinkSync } from 'node:fs'
    const args = process.argv.slice(2)
    const result = spawnSync(process.execPath, [${JSON.stringify(pnpm)}, ...args], { stdio: 'inherit' })
    if (args[0] === 'add' && result.status === 0) unlinkSync(${JSON.stringify(p.coreEntry)})
    process.exitCode = result.status ?? 1
  `)
  const installed = await p.mutate(['add', 'file:./addon', '--offline', '--ignore-scripts'], { args: [runner] })
  expect(installed.exitCode).toBe(1)
  expect(installed.output).toContain('the previous plugin dependencies were restored')
  expect(existsSync(p.coreEntry)).toBe(true)
  expect(existsSync(join(p.modules, 'studio-test-addon'))).toBe(false)
  expect(readFileSync(p.manifestPath)).toEqual(manifest)
  expect(readFileSync(lockPath)).toEqual(lock)
}, 20_000)

it('reinstalls a missing core entry even when the pnpm major and store match', async () => {
  const p = await profile()
  unlinkSync(p.coreEntry)
  const shadow = join(p.modules, '@deepseek-ai', 'dsh-session')
  mkdirSync(shadow)

  const installed = await p.mutate(['add', 'file:./addon', '--offline', '--ignore-scripts'])
  expect(installed.exitCode, installed.output).toBe(0)
  expect(readFileSync(p.coreEntry, 'utf8')).toBe('module.exports = {}\n')
  expect(existsSync(shadow)).toBe(false)
}, 20_000)

it('rebuilds a managed profile with an absolute virtual store path', async () => {
  const p = await profile()
  p.mismatch()
  const record = join(p.dir, 'pnpm-runs.jsonl')
  const runner = join(p.dir, 'pnpm-recording.mjs')
  writeFileSync(runner, `
    import { spawnSync } from 'node:child_process'
    import { appendFileSync } from 'node:fs'
    const args = process.argv.slice(2)
    appendFileSync(${JSON.stringify(record)}, JSON.stringify(args) + '\\n')
    const result = spawnSync(process.execPath, [${JSON.stringify(pnpm)}, ...args], { stdio: 'inherit' })
    process.exitCode = result.status ?? 1
  `)

  const installed = await p.mutate(['add', 'file:./addon', '--offline', '--ignore-scripts'], { args: [runner] })
  expect(installed.exitCode, installed.output).toBe(0)
  const runs = readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[])
  const repair = runs.find(args => args.includes('--frozen-lockfile'))
  const flag = repair?.find(argument => argument.startsWith('--config.virtual-store-dir='))
  expect(flag, JSON.stringify(runs)).toBeDefined()
  const value = flag?.slice('--config.virtual-store-dir='.length) ?? ''
  expect(isAbsolute(value), value).toBe(true)
  expect(realpathSync.native(value)).toBe(realpathSync.native(join(p.modules, '.pnpm')))
}, 20_000)

it('reports a recorded virtual store path that does not resolve to node_modules/.pnpm', async () => {
  const p = await profile()
  const expected = { version: p.metadata.packageManager.slice('pnpm@'.length), storeDir: p.metadata.storeDir }
  const record = (virtualStoreDir: string) => {
    writeFileSync(p.metadataPath, JSON.stringify({ ...readModules(p.metadataPath), virtualStoreDir }))
  }

  expect(profilePackageIssue(p.dir, expected)).toBeUndefined()
  record('.pnpm')
  expect(profilePackageIssue(p.dir, expected)).toBeUndefined()
  record(join(p.modules, '.pnpm'))
  expect(profilePackageIssue(p.dir, expected)).toBeUndefined()
  record('node_modules/.pnpm')
  expect(profilePackageIssue(p.dir, expected)).toBe('the installed pnpm virtual store path is not node_modules/.pnpm')
}, 20_000)

it('starts a repair for a recorded virtual store outside node_modules/.pnpm', async () => {
  const p = await profile()
  writeFileSync(p.metadataPath, JSON.stringify({ ...readModules(p.metadataPath), virtualStoreDir: 'node_modules/.pnpm' }))

  await prepareDesktopProfilePackages(p.dir, p.packageManager)

  const receipt = readFileSync(join(p.dir, '.plugin-manager', 'profile-recovery.log'), 'utf8')
  expect(receipt).toContain('rebuilding the profile package tree: the installed pnpm virtual store path is not node_modules/.pnpm')
}, 20_000)
