import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDesktopPaths } from '../src/paths.ts'
import { createPluginProfile, DesktopProjectManager } from '../src/project-manager.ts'
import { readProfileManifest, writeProfileManifest, readProfilePlugins } from '@deepseek-ai/dsh-app-boot'
import { runtimeFixture } from './runtime-fixture.ts'
import { ALIGNMENT_LOG_FILE } from '../src/plugin-alignment-log.ts'
const roots: string[] = []
function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-test-'))
  roots.push(root)
  return root
}
function seedPlugin(manager: DesktopProjectManager): void {
  const path = join(manager.paths.profile, 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    dependencies: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  manifest.dependencies.plugin = '1.0.0'
  manifest.dsh.profile.bundles.push('plugin')
  writeFileSync(path, JSON.stringify(manifest))
  const directory = join(manager.paths.profile, 'node_modules/plugin')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'plugin', version: '1.0.0', dsh: { bundle: { patch: 'bundle.yml' } } }))
  writeFileSync(join(directory, 'bundle.yml'), '[]\n')
}
function plugins(manager: DesktopProjectManager) {
  return readProfilePlugins({ binName: 'dsh', profileDir: manager.paths.profile,
    installAnchor: join(manager.runtime.dsh, 'node_modules/@deepseek-ai/dsh/package.json') }).dependencies
    .map(({ name, version, enabled }) => ({ name, version, enabled }))
}
function setup(): { root: string; manager: DesktopProjectManager } {
  const root = temporaryRoot()
  const dsh = join(root, 'resources', 'dsh')
  runtimeFixture(dsh)
  return { root, manager: new DesktopProjectManager(resolveDesktopPaths(join(root, '.dsh')), { dsh }) }
}
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop external plugin profile', () => {
  it('adds packaged product bundles to an existing desktop profile while preserving plugin settings', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    writeFileSync(join(manager.paths.profile, 'cordis.patch.yml'), '# user settings\n[]\n')
    writeFileSync(join(manager.paths.profile, 'pnpm-lock.yaml'), 'user lockfile')
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['@kingsoftcloud/agentkit-studio'] } } }))
    await manager.applyRelease()
    const manifest = readProfileManifest('dsh', manager.paths.profile)
    expect(manifest.dsh?.profile?.bundles).toContain('@kingsoftcloud/agentkit-studio')
    expect(manifest.dsh?.profile?.bundles).toContain('plugin')
    expect(manifest.dependencies?.plugin).toBe('1.0.0')
    expect(readFileSync(join(manager.paths.profile, 'cordis.patch.yml'), 'utf8')).toBe('# user settings\n[]\n')
    expect(readFileSync(join(manager.paths.profile, 'pnpm-lock.yaml'), 'utf8')).toBe('user lockfile')
    await manager.applyRelease()
    expect(JSON.parse(readFileSync(join(manager.paths.profile, 'package.json'), 'utf8'))).toEqual(manifest)
  })

  it('keeps sealed product bundles active without rewriting the installed profile package', async () => {
    const { root, manager } = setup()
    const product = '@kingsoftcloud/agentkit-studio'
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [product] } } }))
    const bundled = join(manager.runtime.dsh, 'node_modules', product)
    mkdirSync(bundled, { recursive: true })
    writeFileSync(join(bundled, 'package.json'), JSON.stringify({ name: product, version: '9.0.0' }))
    await manager.applyRelease()

    const installed = join(manager.paths.profile, 'node_modules', product)
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: product, version: '1.0.0' }))
    const profileManifest = join(manager.paths.profile, 'package.json')
    const manifest = JSON.parse(readFileSync(profileManifest, 'utf8')) as { dependencies: Record<string, string> }
    manifest.dependencies[product] = '1.0.0'
    writeFileSync(profileManifest, JSON.stringify(manifest))

    // Extra launch fields are inert: current profile composition never invokes a package manager.
    const launchRuntime = { ...manager.runtime, pnpm: 'unused-pnpm', node: 'unused-node', nodeBin: 'unused-bin' }
    vi.stubEnv('DSH_HOME', join(root, 'home'))
    await new DesktopProjectManager(manager.paths, launchRuntime).applyRelease()

    expect(readProfileManifest('dsh', manager.paths.profile).dsh?.profile?.bundles).toContain(product)
    expect(readProfileManifest('dsh', manager.paths.profile).dependencies?.[product]).toBe('1.0.0')
    expect(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))).toMatchObject({ version: '1.0.0' })
    expect(existsSync(join(root, 'home', 'bundled-plugins'))).toBe(false)
  })

  it('preserves explicit deactivation when a product leaves the sealed runtime', async () => {
    const { manager } = setup()
    const product = '@kingsoftcloud/agentkit-studio'
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [product] } } }))
    await manager.applyRelease()
    const installed = join(manager.paths.profile, 'node_modules', product)
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: product, version: '1.0.0' }))
    const profileManifest = join(manager.paths.profile, 'package.json')
    const manifest = JSON.parse(readFileSync(profileManifest, 'utf8')) as { dependencies: Record<string, string> }
    manifest.dependencies[product] = '1.0.0'
    writeFileSync(profileManifest, JSON.stringify(manifest))
    const current = readProfileManifest('dsh', manager.paths.profile)
    writeProfileManifest(manager.paths.profile, {
      ...current,
      dsh: {
        ...current.dsh,
        profile: {
          ...current.dsh?.profile,
          bundles: (current.dsh?.profile?.bundles ?? []).filter(name => name !== product),
        },
      },
    })
    writeFileSync(join(manager.paths.profile, 'pnpm-lock.yaml'), 'user lockfile')

    writeFileSync(join(manager.runtime.dsh, 'package.json'), '{}')
    await manager.applyRelease()

    expect(readProfileManifest('dsh', manager.paths.profile).dsh?.profile?.bundles).not.toContain(product)
    expect(readProfileManifest('dsh', manager.paths.profile).dependencies?.[product]).toBe('1.0.0')
    expect(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))).toMatchObject({ version: '1.0.0' })
    expect(readFileSync(join(manager.paths.profile, 'pnpm-lock.yaml'), 'utf8')).toBe('user lockfile')
  })

  it('records retained deactivation without claiming runtime replacement', async () => {
    const { root, manager } = setup()
    const product = '@kingsoftcloud/agentkit-studio'
    const logsDirectory = join(root, 'logs')
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [product] } } }))
    const bundled = join(manager.runtime.dsh, 'node_modules', product)
    mkdirSync(bundled, { recursive: true })
    writeFileSync(join(bundled, 'package.json'), JSON.stringify({ name: product, version: '9.0.0' }))
    await manager.applyRelease()
    await manager.disableAllPlugins()
    const installed = join(manager.paths.profile, 'node_modules', product)
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: product, version: '1.0.0' }))
    const profileManifest = join(manager.paths.profile, 'package.json')
    const manifest = JSON.parse(readFileSync(profileManifest, 'utf8')) as { dependencies: Record<string, string> }
    manifest.dependencies[product] = '1.0.0'
    writeFileSync(profileManifest, JSON.stringify(manifest))

    await manager.applyRelease({ logsDirectory })
    const selected = JSON.parse(readFileSync(join(logsDirectory, ALIGNMENT_LOG_FILE), 'utf8')) as Record<string, unknown>
    expect(selected).toMatchObject({
      action: 'kept', bundledPluginVersion: null, loadedPluginVersion: null,
      profileCopies: [{ packageName: product, version: '1.0.0' }],
    })
    expect(readProfileManifest('dsh', manager.paths.profile).dependencies?.[product]).toBe('1.0.0')
    const current = readProfileManifest('dsh', manager.paths.profile)
    writeProfileManifest(manager.paths.profile, {
      ...current,
      dsh: {
        ...current.dsh,
        profile: {
          ...current.dsh?.profile,
          bundles: (current.dsh?.profile?.bundles ?? []).filter(name => name !== product),
        },
      },
    })

    writeFileSync(join(manager.runtime.dsh, 'package.json'), '{}')
    await manager.applyRelease({ logsDirectory })
    const deactivated = JSON.parse(readFileSync(join(logsDirectory, ALIGNMENT_LOG_FILE), 'utf8')) as Record<string, unknown>
    expect(deactivated).toMatchObject({ action: 'kept', loadedPluginVersion: null })
    expect(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))).toMatchObject({ version: '1.0.0' })
    expect(readProfileManifest('dsh', manager.paths.profile).dsh?.profile?.bundles).not.toContain(product)
  })

  it('preserves sealed-product and third-party deactivation across native recovery', async () => {
    const { manager } = setup()
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['@kingsoftcloud/agentkit-studio'] } } }))
    await manager.applyRelease()
    seedPlugin(manager)
    await manager.disableAllPlugins()
    await manager.applyRelease()
    const bundles = readProfileManifest('dsh', manager.paths.profile).dsh?.profile?.bundles
    expect(bundles).not.toContain('@kingsoftcloud/agentkit-studio')
    expect(bundles).not.toContain('plugin')
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['@kingsoftcloud/agentkit-studio', 'new-product-bundle'] } } }))
    await manager.applyRelease()
    expect(readProfileManifest('dsh', manager.paths.profile).dsh?.profile?.bundles).toContain('new-product-bundle')
  })

  it('does not reselect a product explicitly removed from activation by the user', async () => {
    const { manager } = setup()
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['@kingsoftcloud/agentkit-studio'] } } }))
    await manager.applyRelease()
    const manifest = readProfileManifest('dsh', manager.paths.profile)
    writeProfileManifest(manager.paths.profile, {
      ...manifest,
      dsh: {
        ...manifest.dsh,
        profile: {
          ...manifest.dsh?.profile,
          bundles: (manifest.dsh?.profile?.bundles ?? []).filter(name => name !== '@kingsoftcloud/agentkit-studio'),
        },
      },
    })
    await manager.applyRelease()
    expect(readProfileManifest('dsh', manager.paths.profile).dsh?.profile?.bundles).not.toContain('@kingsoftcloud/agentkit-studio')
  })

  it.each(['fresh', 'existing-studio', 'market-enabled', 'market-disabled'])('ships RouteMind disabled unless previously selected for %s profiles', async (kind) => {
    const { manager } = setup()
    const routeMind = 'routemind-studio'
    const manifestPath = join(manager.paths.profile, 'package.json')
    const releaseManifest = join(manager.runtime.dsh, 'package.json')
    if (kind !== 'fresh') {
      await manager.applyRelease()
      if (kind.startsWith('market-')) {
        const manifest = readProfileManifest('dsh', manager.paths.profile)
        manifest.dependencies = { ...manifest.dependencies, [routeMind]: '0.1.2' }
        if (kind === 'market-enabled') manifest.dsh?.profile?.bundles?.push(routeMind)
        writeFileSync(manifestPath, JSON.stringify(manifest))
      }
    }
    writeFileSync(releaseManifest, JSON.stringify({
      dependencies: { [routeMind]: '0.1.2' },
      dsh: { profile: { bundles: ['@kingsoftcloud/agentkit-studio'] } },
    }))
    await manager.applyRelease()
    const read = () => readProfileManifest('dsh', manager.paths.profile)
    const manifest = read()
    expect(manifest.dsh?.profile?.bundles?.includes(routeMind)).toBe(kind === 'market-enabled')
    expect(manifest.dependencies?.[routeMind]).toBe(kind.startsWith('market-') ? '0.1.2' : undefined)
    const next = manifest.dsh!.profile!
    next.bundles = [...new Set([...(next.bundles ?? []), routeMind])]
    writeFileSync(manifestPath, JSON.stringify(manifest))
    await manager.applyRelease()
    expect(read().dsh?.profile?.bundles).toContain(routeMind)
    next.bundles = next.bundles.filter(name => name !== routeMind)
    writeFileSync(manifestPath, JSON.stringify(manifest))
    await manager.applyRelease()
    expect(read().dsh?.profile?.bundles).not.toContain(routeMind)
  })

  it('rejects malformed product activation history without changing the profile', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    const manifestPath = join(manager.paths.profile, 'package.json')
    const before = readFileSync(manifestPath, 'utf8')
    writeFileSync(join(manager.paths.profile, 'desktop-product-bundles.json'), '{broken')
    writeFileSync(join(manager.runtime.dsh, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['product'] } } }))
    await expect(manager.applyRelease()).rejects.toThrow()
    expect(readFileSync(manifestPath, 'utf8')).toBe(before)
  })

  it('uses packaged product bundles for a clean profile without relying on launch environment', async () => {
    const { manager } = setup()
    const manifestPath = join(manager.runtime.dsh, 'package.json')
    writeFileSync(manifestPath, JSON.stringify({ type: 'module', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@kingsoftcloud/agentkit-studio'] } } }))
    await manager.applyRelease()
    const manifest = readProfileManifest('dsh', manager.paths.profile)
    expect(manifest.dsh?.profile?.bundles).toContain('@kingsoftcloud/agentkit-studio')
  })
  it('preserves installed packages, profile state, and the lockfile when preparing a launch', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const profile = manager.paths.profile
    const name = '@deepseek-ai/dsh-web-app'
    const path = join(profile, 'node_modules', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
    const manifestPath = join(profile, 'package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
    manifest.dependencies[name] = '1.0.0'
    writeFileSync(manifestPath, JSON.stringify(manifest))
    writeFileSync(join(profile, 'desktop-runtime-state.json'), JSON.stringify({ links: [] }))
    writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    const files = [
      'package.json',
      'pnpm-workspace.yaml',
      'desktop-runtime-state.json',
      'pnpm-lock.yaml',
      `node_modules/${name}/package.json`,
      'node_modules/plugin/package.json',
      'node_modules/plugin/bundle.yml',
    ]
    const before = files.map(file => readFileSync(join(profile, file), 'utf8'))

    await expect(manager.applyRelease()).resolves.toBeUndefined()

    expect(files.map(file => readFileSync(join(profile, file), 'utf8'))).toEqual(before)
    expect(lstatSync(path).isDirectory()).toBe(true)
    expect(lstatSync(join(profile, 'node_modules/plugin')).isDirectory()).toBe(true)
  })
  it('reuses plugin files without scanning manifests and can disable them', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const manifest = join(manager.paths.profile, 'node_modules/plugin/package.json')
    writeFileSync(manifest, '{broken')
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    await manager.disableAllPlugins()
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    expect(readFileSync(manifest, 'utf8')).toBe('{broken')
  })

  it('disables every third-party bundle without reading a broken plugin patch declaration', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const patch = join(manager.paths.profile, 'node_modules/plugin/bundle.yml')
    unlinkSync(patch)
    await manager.disableAllPlugins()
    expect((JSON.parse(readFileSync(join(manager.paths.profile, 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }).dsh.profile.bundles).not.toContain('plugin')
    expect(existsSync(join(manager.paths.profile, 'node_modules/plugin/package.json'))).toBe(true)
    await expect(manager.applyRelease()).resolves.toBeUndefined()
  })

  it('disables plugins before runtime initialization and backs up the patch while preserving package files', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const patch = join(manager.paths.profile, 'cordis.patch.yml')
    writeFileSync(patch, ': broken')
    const uninitialized = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh: 'missing-runtime' })
    const backupPath = await uninitialized.disableAllPlugins()
    expect(existsSync(patch)).toBe(false)
    const backups = readdirSync(manager.paths.profile).filter(name => name.startsWith('cordis.patch.yml.bak-'))
    expect(backups).toHaveLength(1)
    expect(backupPath).toBe(join(manager.paths.profile, backups[0]!))
    expect(readFileSync(join(manager.paths.profile, backups[0]!), 'utf8')).toBe(': broken')
    expect(existsSync(join(manager.paths.profile, 'node_modules/plugin/package.json'))).toBe(true)
    const manifest = readProfileManifest('dsh', manager.paths.profile) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.dependencies?.plugin).toBe('1.0.0')
    expect(manifest.dsh?.profile?.bundles).not.toContain('plugin')
    expect(manifest.dsh?.profile?.bundles).toContain('@deepseek-ai/dsh-web-app')
    await manager.applyRelease()
    expect(readFileSync(patch, 'utf8')).toContain('[]')
  })

  it('needs no runtime or package manifest when no plugins have been installed', async () => {
    const { manager } = setup()
    await expect(manager.disableAllPlugins()).resolves.toBeUndefined()
    expect(existsSync(join(manager.paths.profile, 'package.json'))).toBe(false)
    expect(existsSync(manager.paths.lock)).toBe(false)
  })

  it('reports invalid profile JSON without replacing it', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    const path = join(manager.paths.profile, 'package.json')
    writeFileSync(path, '{broken')
    await expect(manager.disableAllPlugins()).rejects.toThrow()
    expect(readFileSync(path, 'utf8')).toBe('{broken')
    expect(existsSync(manager.paths.lock)).toBe(false)
  })

  it('initializes the same pnpm settings as a Web profile without a Desktop build allowlist', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    expect(readFileSync(join(manager.paths.profile, 'pnpm-workspace.yaml'), 'utf8'))
      .toBe('packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  })

  it('opens a linked profile and migrates only the generated pnpm defaults', async () => {
    const { root, manager } = setup()
    const target = join(root, 'linked-profile')
    mkdirSync(target)
    mkdirSync(join(manager.paths.profile, '..'), { recursive: true })
    symlinkSync(target, manager.paths.profile, process.platform === 'win32' ? 'junction' : 'dir')
    await manager.applyRelease()
    const path = join(target, 'pnpm-workspace.yaml')
    const defaults = readFileSync(path, 'utf8')
    writeFileSync(path, `${defaults}strictDepBuilds: true\nallowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  "@deepseek-ai/dsh-subprocess-local": true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`)
    await manager.applyRelease()
    expect(readFileSync(path, 'utf8')).toBe(defaults)
    const custom = `${defaults}allowBuilds:\n  my-plugin: true\n`
    writeFileSync(path, custom)
    await manager.applyRelease()
    expect(readFileSync(path, 'utf8')).toBe(custom)
  })

  it('reports damaged application metadata as a reinstall failure', async () => {
    const { manager } = setup()
    writeFileSync(join(manager.runtime.dsh, 'desktop-runtime.json'), '{broken')
    await expect(manager.applyRelease()).rejects.toThrow()
  })

  it('preserves unknown files when initializing a profile', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    writeFileSync(join(manager.paths.profile, '.DS_Store'), 'metadata')
    writeFileSync(join(manager.paths.profile, 'user-file'), 'retain')
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    expect(readFileSync(join(manager.paths.profile, '.DS_Store'), 'utf8')).toBe('metadata')
    expect(readFileSync(join(manager.paths.profile, 'user-file'), 'utf8')).toBe('retain')
    expect(readFileSync(join(manager.paths.profile, 'cordis.patch.yml'), 'utf8')).toContain('[]')
    expect(existsSync(join(manager.paths.profile, 'desktop-runtime-state.json'))).toBe(false)
  })

  it('initializes and restarts offline without executing pnpm', async () => {
    const { manager } = setup()
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    expect(plugins(manager)).toEqual([])
    expect(JSON.parse(readFileSync(join(manager.paths.profile, 'package.json'), 'utf8'))).toMatchObject({ dependencies: {} })
  })

  it.skipIf(process.platform !== 'win32')('reuses the profile when the launch path changes only Windows letter casing', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    const relaunched = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh: manager.runtime.dsh.toUpperCase() })
    await expect(relaunched.applyRelease()).resolves.toBeUndefined()
  })

  it.each(['changed', 'same-size', 'extra', 'missing'])('starts and reuses a profile without checking %s runtime bytes', async (operation) => {
    const { manager } = setup()
    if (operation === 'changed') writeFileSync(join(manager.runtime.dsh, 'package.json'), '{}')
    if (operation === 'same-size') writeFileSync(join(manager.runtime.dsh, 'package.json'), '{"type":"Module"}\n')
    if (operation === 'extra') writeFileSync(join(manager.runtime.dsh, 'extra'), '')
    if (operation === 'missing') unlinkSync(join(manager.runtime.dsh, 'package.json'))
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    const relaunched = new DesktopProjectManager(manager.paths, manager.runtime)
    await expect(relaunched.applyRelease()).resolves.toBeUndefined()
    expect(existsSync(manager.paths.profile)).toBe(true)
  })

  it('keeps plugin files and patches through a compatible release and application relocation', async () => {
    const { root, manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    writeFileSync(join(manager.paths.profile, 'cordis.patch.yml'), '[]\n')
    const nextRoot = join(root, 'relocated', 'dsh')
    runtimeFixture(nextRoot, '1.1.0')
    const next = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh: nextRoot })
    await expect(next.applyRelease()).resolves.toBeUndefined()
    expect(plugins(next)).toEqual(plugins(manager))
    expect(readFileSync(join(manager.paths.profile, 'cordis.patch.yml'), 'utf8')).toBe('[]\n')
    expect(readFileSync(join(manager.paths.profile, 'node_modules/plugin/bundle.yml'), 'utf8')).toBe('[]\n')
  })

  it('preserves plugin files without running pnpm when bundled Node changes', async () => {
    const { root, manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const dsh = join(root, 'new-node')
    runtimeFixture(dsh, '1.1.0', '24.18.0')
    const next = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh })
    await next.applyRelease()
    expect(plugins(next)).toEqual([{ name: 'plugin', version: '1.0.0', enabled: true }])
  })

  it('allows peer version mismatches to reach Host startup and remain available for recovery', async () => {
    const { root, manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const dsh = join(root, 'next-major')
    runtimeFixture(dsh, '2.0.0')
    const next = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh })
    await expect(next.applyRelease()).resolves.toBeUndefined()
    await next.disableAllPlugins()
    expect(plugins(next)).toEqual([{ name: 'plugin', version: '1.0.0', enabled: false }])
  })
})

describe.each(['applyRelease', 'disableAllPlugins'] as const)('desktop profile lock during %s', (operation) => {
  it('preserves a live owner lock and leaves the profile untouched', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    const owner = `${String(process.pid)}\n`
    writeFileSync(manager.paths.lock, owner)
    await expect(manager[operation]()).rejects.toThrow('another profile operation is active')
    expect(readFileSync(manager.paths.lock, 'utf8')).toBe(owner)
    expect(readdirSync(manager.paths.profile)).toEqual(['lock'])
  })

  it('reclaims a stale owner lock and releases it after the operation', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    writeFileSync(manager.paths.lock, `${String(process.pid)}\n`)
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process absent'), { code: 'ESRCH' })
    })
    try {
      await expect(manager[operation]()).resolves.toBeUndefined()
      expect(probe).toHaveBeenCalledExactlyOnceWith(process.pid, 0)
      expect(existsSync(manager.paths.lock)).toBe(false)
    } finally {
      probe.mockRestore()
    }
  })

  it.each(['invalid', '0', '-1', '9007199254740992'])('preserves a lock with invalid owner %s', async (owner) => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    writeFileSync(manager.paths.lock, owner)
    await expect(manager[operation]()).rejects.toThrow('another profile operation is active')
    expect(readFileSync(manager.paths.lock, 'utf8')).toBe(owner)
  })

  it('rejects a directory at the lock path', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.lock, { recursive: true })
    await expect(manager[operation]()).rejects.toThrow('profile lock is not a regular file')
    expect(lstatSync(manager.paths.lock).isDirectory()).toBe(true)
  })

  it('rejects a linked lock without touching its target', async () => {
    const { root, manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    const target = join(root, 'lock-target')
    mkdirSync(target)
    writeFileSync(join(target, 'sentinel'), 'retain')
    symlinkSync(target, manager.paths.lock, process.platform === 'win32' ? 'junction' : 'dir')
    try {
      await expect(manager[operation]()).rejects.toThrow('profile lock is not a regular file')
      expect(lstatSync(manager.paths.lock).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(target, 'sentinel'), 'utf8')).toBe('retain')
    } finally {
      unlinkSync(manager.paths.lock)
    }
  })
})

describe('desktop link-backend projections', () => {
  it('removes .dsh-module-fallback projections when preparing a launch', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    const profile = manager.paths.profile
    const target = join(profile, 'node_modules', 'my-bundle', 'node_modules', 'bridge')
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'bridge', version: '1.0.0' }))
    const owned = join(profile, '.dsh-module-fallback', 'node_modules', 'bridge')
    mkdirSync(dirname(owned), { recursive: true })
    symlinkSync(target, owned, process.platform === 'win32' ? 'junction' : 'dir')
    symlinkSync(owned, join(profile, 'node_modules', 'bridge'), process.platform === 'win32' ? 'junction' : 'dir')

    await manager.applyRelease()

    expect(existsSync(join(profile, '.dsh-module-fallback'))).toBe(false)
    expect(lstatSync(join(profile, 'node_modules', 'bridge'), { throwIfNoEntry: false })).toBeUndefined()
    expect(existsSync(join(target, 'package.json'))).toBe(true)
  })
})


it('adds the Desktop bundle to an existing profile before third-party overrides only once', () => {
  const root = temporaryRoot()
  createPluginProfile(root)
  const manifest = readProfileManifest('test', root)
  writeProfileManifest(root, { ...manifest, dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'third-party'] } } })
  createPluginProfile(root)
  createPluginProfile(root)
  expect(readProfileManifest('test', root).dsh?.profile?.bundles).toEqual([
    '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host', 'third-party',
  ])
})
