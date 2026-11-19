/** Desktop profile initialization and native recovery. */

import {
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  closeSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  DESKTOP_HOST_PACKAGE,
  desktopCorePackageOverrides,
  verifyDesktopCorePackageSet,
} from './core-package-set.ts'
import type { DesktopPaths } from './paths.ts'
import type { DesktopRelease } from './release.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import { writeAlignmentReport, type AlignmentLogCopy, type PluginMigrationOutcome } from './plugin-alignment-log.ts'
import { initProfile, readProfileManifest, writeProfileBundles, removeLinkProjections, sanitizeProfile } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES, type ProfileTemplate } from '@deepseek-ai/dsh-official-bundles'

const PROJECT_NAME = '@deepseek-ai/dsh-desktop-runtime'
const DSH_PACKAGE = '@deepseek-ai/dsh'
const CORE_BUILD_PACKAGE = '@deepseek-ai/dsh-subprocess-local'
const WEB_PROFILE = PROFILE_TEMPLATES.web as ProfileTemplate
const DESKTOP_BUNDLES = [...WEB_PROFILE.bundles, DESKTOP_HOST_PACKAGE]
const WORKSPACE_SETTINGS = 'nodeLinker: hoisted\nautoInstallPeers: false\n'

function configuredPluginBundles(): string[] {
  const raw = process.env.DSH_DESKTOP_PLUGIN_BUNDLES?.trim()
  if (raw === undefined || raw === '') return []
  return [...new Set(raw.split(',').map(value => value.trim()).filter(Boolean))]
}
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, undefined, 2)}\n`, { mode: 0o600 })
}

function packageVersion(directory: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

function activationHistory(projectDir: string): readonly string[] {
  try {
    const history: unknown = JSON.parse(readFileSync(join(projectDir, 'desktop-product-bundles.json'), 'utf8'))
    return Array.isArray(history) ? history.filter((value): value is string => typeof value === 'string') : []
  } catch {
    return []
  }
}

function selectedBundles(projectDir: string): readonly string[] {
  try {
    return readProfileManifest('dsh', projectDir).dsh?.profile?.bundles ?? []
  } catch {
    return []
  }
}

function workspaceFile(overrides: Readonly<Record<string, string>> = {}): string {
  const entries = Object.entries(overrides).sort(([left], [right]) => left.localeCompare(right))
  const overrideSection = entries.length === 0
    ? ''
    : `overrides:\n${entries.map(([name, spec]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`).join('\n')}\n`
  if (entries.length === 0) return `packages:\n  - .\n\n${WORKSPACE_SETTINGS}`
  const coreBuildSpec = overrides[CORE_BUILD_PACKAGE]
  const coreBuildKey = coreBuildSpec === undefined
    ? CORE_BUILD_PACKAGE
    : `${CORE_BUILD_PACKAGE}@${coreBuildSpec.replace('file:./', 'file:')}`
  return `packages:\n  - .\n\n${overrideSection}${WORKSPACE_SETTINGS}allowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  ${JSON.stringify(coreBuildKey)}: true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`
}

function migrateProfileSettings(projectDir: string): void {
  const path = join(projectDir, 'pnpm-workspace.yaml')
  if (!existsSync(path)) return
  const legacy = `packages:\n  - .\n\n${WORKSPACE_SETTINGS}strictDepBuilds: true\nallowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  "${CORE_BUILD_PACKAGE}": true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`
  if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') === legacy) {
    writeFileSync(path, workspaceFile())
  }
}

/** Initializes the Desktop profile and disables third-party bundles during recovery. */
export class DesktopProjectManager {
  /**
   * @param paths - Electron-owned package state and reserved desktop profile paths.
   * @param runtime - location of the bundled application runtime.
   */
  constructor(
    readonly paths: DesktopPaths,
    readonly runtime: { readonly dsh: string },
  ) {}

  /**
   * Back up the profile patch and disable third-party bundles without loading application resources.
   * The caller must stop the Host first.
   * @returns Backup path after the locked profile write, or undefined if the patch was absent.
   */
  async disableAllPlugins(): Promise<string | undefined> {
    return this.withLock(() => sanitizeProfile('dsh', this.paths.profile, DESKTOP_BUNDLES))
  }

  /** Inspect activation and profile resolution without changing packages or selection. */
  private inspectMigration(): {
    copies: readonly AlignmentLogCopy[]
    outcomes: readonly PluginMigrationOutcome[]
    bundledVersion: string | undefined
    loadedVersion: string | undefined
  } {
    const products = readRuntimeProfileBundles(this.runtime.dsh).filter(name => !DESKTOP_BUNDLES.includes(name))
    const history = activationHistory(this.paths.profile)
    const selected = selectedBundles(this.paths.profile)
    const copiesByName = new Map<string, AlignmentLogCopy>()
    for (const packageName of new Set([...history, ...products])) {
      const path = join(this.paths.profile, 'node_modules', packageName)
      if (!existsSync(path)) continue
      copiesByName.set(packageName, { packageName, path, version: packageVersion(path) ?? null })
    }
    const copies = [...copiesByName.values()]
    const outcomes: PluginMigrationOutcome[] = []
    for (const packageName of products) {
      const copy = copiesByName.get(packageName)
      const bundledVersion = packageVersion(join(this.runtime.dsh, 'node_modules', packageName))
      const resolvedVersion = copy === undefined ? bundledVersion : copy.version ?? undefined
      if (!history.includes(packageName)) {
        outcomes.push({
          packageName, action: 'reselected', previousVersion: copy?.version ?? undefined, bundledVersion,
          resolvedVersion, profileCopyPath: copy?.path, installationBacked: copy === undefined,
          reason: 'currently sealed product is selected by activation history',
        })
        continue
      }
      if (selected.includes(packageName) && copy !== undefined && (bundledVersion === undefined || copy.version !== bundledVersion)) {
        const warning = bundledVersion === undefined
          ? 'sealed runtime copy is unavailable; the profile package remains selected'
          : `profile package ${copy.version ?? 'unknown'} shadows sealed runtime ${bundledVersion} and is left unchanged`
        outcomes.push({
          packageName, action: 'degraded', previousVersion: copy.version ?? undefined, bundledVersion,
          resolvedVersion, profileCopyPath: copy.path, installationBacked: false,
          reason: 'profile package takes precedence and is not rewritten', warning,
        })
      }
    }
    return {
      copies, outcomes,
      bundledVersion: outcomes.find(outcome => outcome.bundledVersion !== undefined)?.bundledVersion,
      loadedVersion: outcomes.find(outcome => outcome.resolvedVersion !== undefined)?.resolvedVersion,
    }
  }

  /**
   * Load application metadata and prepare the external plugin profile without installing packages.
   * @param options - startup diagnostics owned by the shell; omitted by recovery-only callers.
   */
  async applyRelease(options: { readonly logsDirectory?: string | undefined } = {}): Promise<void> {
    await this.withLock(() => {
      // Validation only: an unreadable or mismatched runtime descriptor stops preparation before the Host starts.
      readDesktopRuntime(this.runtime.dsh)
      migrateProfileSettings(this.paths.profile)
      const migration = options.logsDirectory === undefined ? undefined : this.inspectMigration()
      createPluginProfile(this.paths.profile, readRuntimeProfileBundles(this.runtime.dsh))
      removeLinkProjections(this.paths.profile)
      if (options.logsDirectory !== undefined && migration !== undefined) {
        writeAlignmentReport(options.logsDirectory, migration)
      }
    })
  }

  private async withLock<T>(operation: () => T | Promise<T>): Promise<T> {
    mkdirSync(this.paths.profile, { recursive: true, mode: 0o700 })
    const lockPath = join(realpathSync(this.paths.profile), 'lock')
    let descriptor: number
    try {
      descriptor = openSync(lockPath, 'wx', 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const lock = lstatSync(lockPath)
        if (lock.isSymbolicLink() || !lock.isFile()) {
          throw new Error('desktop project: profile lock is not a regular file')
        }
        const owner = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10)
        let active = !Number.isSafeInteger(owner) || owner <= 0
        if (!active) {
          try {
            process.kill(owner, 0)
            active = true
          } catch (signalError) {
            active = (signalError as NodeJS.ErrnoException).code !== 'ESRCH'
          }
        }
        if (active) throw new Error('desktop project: another profile operation is active')
        unlinkSync(lockPath)
        descriptor = openSync(lockPath, 'wx', 0o600)
      } else {
        throw error
      }
    }
    try {
      writeSync(descriptor, `${String(process.pid)}\n`)
      fsyncSync(descriptor)
      return await operation()
    } finally {
      closeSync(descriptor)
      unlinkSync(lockPath)
    }
  }
}

/** Create build-only project metadata for materializing the signed runtime. */
export function createRuntimeProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const packageSet = verifyDesktopCorePackageSet(projectDir, release.version)
  const rawIndex = process.env.DSH_DESKTOP_DEFAULT_PLUGIN_INDEX_URL
  const parsedIndex = rawIndex ? URL.parse(rawIndex) : null
  if (rawIndex && (parsedIndex === null || parsedIndex.protocol !== 'https:' || parsedIndex.username !== ''
    || parsedIndex.password !== '' || parsedIndex.search !== '' || parsedIndex.hash !== '')) {
    throw new Error('desktop default plugin index must be an absolute HTTPS URL without credentials, query, or fragment')
  }
  const defaultPluginIndexUrl = parsedIndex?.href
  const bundles = new Set([...DESKTOP_BUNDLES, ...configuredPluginBundles()])
  if (defaultPluginIndexUrl) bundles.add('@deepseek-ai/dsh-experimental-plugin-market-bundle')
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: desktopCorePackageOverrides(packageSet),
    dsh: { profile: { bundles: [...bundles], ...defaultPluginIndexUrl ? { defaultPluginIndexUrl } : {} } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(
    join(projectDir, 'pnpm-workspace.yaml'),
    workspaceFile(desktopCorePackageOverrides(packageSet)),
    { mode: 0o600 },
  )
}

/**
 * Create metadata for the unpackaged development project that links the current workspace.
 * @param projectDir - Disposable development profile directory.
 * @param release - Release identity shared by the linked CLI package and Electron shell.
 */
export function createDevelopmentProjectMetadata(projectDir: string, release: DesktopRelease): void {
  mkdirSync(projectDir, { recursive: true, mode: 0o700 })
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    version: '0.0.0',
    dependencies: {
      [DSH_PACKAGE]: release.version,
      [DESKTOP_HOST_PACKAGE]: release.version,
    },
    dsh: { profile: { bundles: [...DESKTOP_BUNDLES] } },
  }
  writeJson(join(projectDir, 'package.json'), manifest)
  writeFileSync(join(projectDir, 'pnpm-workspace.yaml'), workspaceFile(), { mode: 0o600 })
}

function ensureDesktopHost(projectDir: string): void {
  const manifest = readProfileManifest('dsh', projectDir)
  const selected = manifest.dsh?.profile?.bundles ?? []
  if (selected.includes(DESKTOP_HOST_PACKAGE)) return
  const hostIndex = selected.findLastIndex(name => WEB_PROFILE.bundles.includes(name)) + 1
  writeProfileBundles(projectDir, manifest, [
    ...selected.slice(0, hostIndex), DESKTOP_HOST_PACKAGE, ...selected.slice(hostIndex),
  ])
}

/**
 * Initialize profile files and add newly shipped product bundles once, without installing packages.
 * Explicit deactivation persists across native recovery and runtime changes;
 * third-party bundle deactivation remains in the profile manifest.
 * @param projectDir - Desktop-owned external plugin profile directory.
 * @param bundles - Default bundle list from the packaged runtime.
 */
export function createPluginProfile(projectDir: string, bundles: readonly string[] = DESKTOP_BUNDLES): void {
  initProfile(projectDir, [...bundles])
  ensureDesktopHost(projectDir)
  const products = bundles.filter(name => !DESKTOP_BUNDLES.includes(name))
  if (products.length === 0) return
  const historyPath = join(projectDir, 'desktop-product-bundles.json')
  const history: unknown = existsSync(historyPath) ? JSON.parse(readFileSync(historyPath, 'utf8')) : []
  if (!Array.isArray(history) || history.some(name => typeof name !== 'string' || name.trim() === '')) {
    throw new Error('desktop project: invalid product bundle activation history')
  }
  const added = products.filter(name => !history.includes(name))
  if (added.length === 0) return
  const manifest = readProfileManifest('dsh', projectDir)
  const current = manifest.dsh?.profile?.bundles ?? []
  if (!Array.isArray(current) || current.some(name => typeof name !== 'string' || name.trim() === '')) {
    throw new Error('desktop project: invalid profile bundle list')
  }
  const missing = added.filter(name => !current.includes(name))
  if (missing.length > 0) writeProfileBundles(projectDir, manifest, [...current, ...missing])
  // Persist after the manifest so an interrupted launch can retry the addition.
  // Remember observed defaults even when recovery later disables the bundle.
  writeJson(historyPath, [...new Set([...(history as string[]), ...products])])
}

/** Product defaults travel with the sealed runtime, never with launch-time environment. */
export function readRuntimeProfileBundles(runtimeDir: string): string[] {
  const manifestPath = join(runtimeDir, 'package.json')
  // Preserve the older runtime's default profile; byte qualification remains
  // the runtime verifier's job rather than every profile metadata operation.
  if (!existsSync(manifestPath)) return [...DESKTOP_BUNDLES]
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh?: { profile?: { bundles?: unknown } } }
  const bundles = manifest.dsh?.profile?.bundles
  if (bundles === undefined) return [...DESKTOP_BUNDLES]
  if (!Array.isArray(bundles) || bundles.some(value => typeof value !== 'string' || value.trim() === '')) {
    throw new Error('desktop runtime: invalid bundled product profile')
  }
  return [...new Set([...DESKTOP_BUNDLES, ...bundles])]
}
