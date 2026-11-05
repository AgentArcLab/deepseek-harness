import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { discardFullUpdateBlockmaps } from '../src/mac-full-update-cache.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'full-update-cache-'))
  roots.push(root)
  const pending = join(root, 'studio-updater', 'pending')
  await mkdir(pending, { recursive: true })
  const downloadedFile = join(pending, 'release.zip')
  const cacheBlockmap = join(root, 'studio-updater', 'current.blockmap')
  const pendingBlockmap = join(pending, 'current.blockmap')
  await Promise.all([downloadedFile, cacheBlockmap, pendingBlockmap].map(path => writeFile(path, 'fixture')))
  return { downloadedFile, cacheBlockmap, pendingBlockmap }
}

it('removes cache and pending blockmaps only for a native full Studio download', async () => {
  const f = await fixture()
  expect(discardFullUpdateBlockmaps({ agentkitUpdateMode: 'full', downloadedFile: f.downloadedFile }, { platform: 'darwin' })).toBe(true)
  expect(existsSync(f.cacheBlockmap)).toBe(false)
  expect(existsSync(f.pendingBlockmap)).toBe(false)
  expect(existsSync(f.downloadedFile)).toBe(true)
})

it('leaves differential and non-macOS cache files untouched', async () => {
  const f = await fixture()
  expect(discardFullUpdateBlockmaps({ agentkitUpdateMode: 'differential', downloadedFile: f.downloadedFile }, { platform: 'darwin' })).toBe(false)
  expect(discardFullUpdateBlockmaps({ agentkitUpdateMode: 'full', downloadedFile: f.downloadedFile }, { platform: 'win32' })).toBe(false)
  expect(existsSync(f.cacheBlockmap)).toBe(true)
  expect(existsSync(f.pendingBlockmap)).toBe(true)
})

it('rejects a full-download event without the native updater path', () => {
  expect(() => discardFullUpdateBlockmaps({ agentkitUpdateMode: 'full', downloadedFile: '/tmp/release.zip' }, { platform: 'darwin' }))
    .toThrow(/native updater download path/u)
})
