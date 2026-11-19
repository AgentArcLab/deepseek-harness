import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app } from 'electron'
import { DesktopUpdateSettings } from './update-settings.ts'
import type { StudioTelemetryStatus } from './ipc.ts'

async function purgeOutbox(directory: string): Promise<void> {
  const path = join(directory, 'outbox.jsonl')
  const temporary = join(directory, 'outbox-' + randomUUID() + '.tmp')
  try {
    if ((await stat(path)).size > 6 * 1024 * 1024) return
    const first = (await readFile(path, 'utf8')).split('\n', 1)[0]
    const state = JSON.parse(first ?? '') as Record<string, unknown>
    if (state.version !== 1) return
    await writeFile(temporary, JSON.stringify({ ...state, launch: null, update: null, finishedRuns: {}, retryAt: 0 }) + '\n',
      { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  } catch { /* Missing state is normal and on-disk choices take precedence on upgrade. */ }
  finally { await rm(temporary, { force: true }).catch(() => {}) }
}

export interface StudioTelemetry {
  status(): StudioTelemetryStatus
  setPreference(category: unknown, enabled: unknown): Promise<StudioTelemetryStatus>
  stopAll(options?: { clear?: boolean }): Promise<StudioTelemetryStatus>
  preview(mode: 'queued' | 'example'): string
  beginLaunch(): void
  finishLaunch(outcome: 'ready' | 'failed' | 'canceled', duration?: number): void
  activity(): void
  track(name: string, props: Record<string, unknown>): void
  startUpdate(targetVersion: string): Promise<void>
  finishUpdate(outcome: 'applied' | 'failed'): void
  localRun(message: Record<string, unknown>): void
  drain(): Promise<void>
}

interface StudioTelemetryExports {
  resolveDesktopTelemetryConfig(options: {
    release: unknown
    selfHosted: string | undefined
    disabled: string | undefined
    packaged: boolean
  }): unknown
  createDesktopTelemetry(options: {
    directory: string
    config: unknown
    dimensions: Record<string, string>
  }): Promise<StudioTelemetry>
}

/**
 * Load the Studio-owned sender from immutable packaging inputs. Native DSH
 * artifacts don't carry it. A development run may point at its own staged inputs.
 */
export async function openStudioTelemetry(): Promise<StudioTelemetry | undefined> {
  const source = app.isPackaged ? join(process.resourcesPath, 'studio-telemetry') : process.env.DSH_STUDIO_TELEMETRY_RESOURCES
  if (!source) return undefined
  const directory = join(app.getPath('userData'), 'studio-telemetry')
  try {
    const release = JSON.parse(await readFile(join(source, 'policy.json'), 'utf8')) as { buildOff?: boolean }
    if (release.buildOff === true) {
      await purgeOutbox(directory)
      return undefined
    }
    const api = await import(pathToFileURL(join(source, 'desktop.mjs')).href) as StudioTelemetryExports
    const config = api.resolveDesktopTelemetryConfig({
      release, selfHosted: process.env.AGENTKIT_TELEMETRY_ENDPOINT,
      disabled: process.env.AGENTKIT_TELEMETRY_DISABLED, packaged: app.isPackaged,
    })
    const settings = await new DesktopUpdateSettings(app.getPath('userData')).load()
    const channel = settings.kind === 'ready' ? settings.channel : 'stable'
    return await api.createDesktopTelemetry({ directory, config, dimensions: {
      app_version: app.getVersion(), channel,
      platform: process.platform, arch: process.arch,
    } })
  } catch {
    console.warn('Studio telemetry is unavailable')
    return undefined
  }
}
