import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openStudioTelemetry } from '../src/studio-telemetry.ts'

const electron = vi.hoisted(() => ({
  app: {
    isPackaged: false,
    getVersion: () => '9.8.7',
    getPath: ((_name: string) => '') as (name: string) => string,
  },
}))
vi.mock('electron', () => ({ app: electron.app }))

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'studio-telemetry-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  electron.app.getPath = () => root
  const resources = join(root, 'resources')
  await mkdir(resources, { recursive: true })
  return { root, resources }
}

async function unlockedNightly(root: string): Promise<void> {
  const settings = join(root, 'desktop', 'settings.json')
  await mkdir(join(root, 'desktop'), { recursive: true })
  await writeFile(settings, JSON.stringify({ version: '1', updates: { channel: 'nightly', channelUnlocked: true } }), { mode: 0o600 })
}

describe('Studio telemetry package resource', () => {
  it('forwards the policy revision and effective update channel to the sender', async () => {
    const { root, resources } = await fixture()
    await unlockedNightly(root)
    await writeFile(join(resources, 'policy.json'), JSON.stringify({ revision: 3, buildOff: false }))
    await writeFile(join(resources, 'desktop.mjs'), `
      globalThis.__studioTelemetryCalls = { resolve: [], create: [] }
      export function resolveDesktopTelemetryConfig(options) {
        globalThis.__studioTelemetryCalls.resolve.push(options)
        return { marker: 'resolved-config' }
      }
      export async function createDesktopTelemetry(options) {
        globalThis.__studioTelemetryCalls.create.push(options)
        return { marker: 'sender' }
      }
    `)
    vi.stubEnv('DSH_STUDIO_TELEMETRY_RESOURCES', resources)
    vi.stubEnv('AGENTKIT_TELEMETRY_ENDPOINT', 'https://telemetry.example.invalid')
    vi.stubEnv('AGENTKIT_TELEMETRY_DISABLED', 'false')

    const sender = await openStudioTelemetry()
    expect(sender).toEqual({ marker: 'sender' })
    const calls = (globalThis as unknown as {
      __studioTelemetryCalls: { resolve: Record<string, unknown>[]; create: Record<string, unknown>[] }
    }).__studioTelemetryCalls
    expect(calls.resolve).toEqual([{
      release: { revision: 3, buildOff: false },
      selfHosted: 'https://telemetry.example.invalid', disabled: 'false', packaged: false,
    }])
    expect(calls.create).toEqual([{
      directory: join(root, 'studio-telemetry'),
      config: { marker: 'resolved-config' },
      dimensions: { app_version: '9.8.7', channel: 'nightly', platform: process.platform, arch: process.arch },
    }])
    Reflect.deleteProperty(globalThis, '__studioTelemetryCalls')
  })

  it('retires in-flight launch, update, and queued payload on build-off without changing opt-in choices', async () => {
    const { resources } = await fixture()
    await writeFile(join(resources, 'policy.json'), JSON.stringify({ revision: 3, buildOff: true }))
    vi.stubEnv('DSH_STUDIO_TELEMETRY_RESOURCES', resources)
    const userData = electron.app.getPath('userData') as string
    const directory = join(userData, 'studio-telemetry')
    await mkdir(directory, { recursive: true })
    const outbox = join(directory, 'outbox.jsonl')
    const preferences = { basic: true, crash: false, run: true }
    const first = {
      version: 1, launch: { id: 'launch' }, update: { id: 'update' }, finishedRuns: { run: true }, retryAt: 99,
      enabled: preferences, installId: 'synthetic-install',
    }
    const trailing = JSON.stringify({ eventName: 'synthetic.queued' })
    await writeFile(outbox, `${JSON.stringify(first)}\n${trailing}\n`, { mode: 0o600 })

    await expect(openStudioTelemetry()).resolves.toBeUndefined()
    const lines = (await readFile(outbox, 'utf8')).trimEnd().split('\n')
    expect(JSON.parse(lines[0]!)).toMatchObject({
      launch: null, update: null, finishedRuns: {}, retryAt: 0,
      enabled: preferences, installId: 'synthetic-install',
    })
    expect(lines).toHaveLength(1)
  })

  it('does nothing when no Studio package resource is configured', async () => {
    await fixture()
    await expect(openStudioTelemetry()).resolves.toBeUndefined()
  })
})
