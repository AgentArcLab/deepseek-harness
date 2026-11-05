import { expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const sharedHome = join(tmpdir(), 'studio-paths-shared-dsh')
import { resolveDesktopPaths } from '../src/paths.ts'
it('Windows Studio isolates plugin state while retaining the DSH home', () => {
  expect(resolveDesktopPaths(sharedHome, 'win32', 'AgentKit Studio')).toEqual({
    profile: join(sharedHome, 'profiles', 'desktop-agentkit-studio'),
    lock: join(sharedHome, 'profiles', 'desktop-agentkit-studio', 'lock'),
  })
  expect(resolveDesktopPaths(sharedHome, 'darwin', 'AgentKit Studio').profile).toBe(join(sharedHome, 'profiles', 'desktop'))
  expect(resolveDesktopPaths(sharedHome, 'win32', 'DeepSeek Harness').profile).toBe(join(sharedHome, 'profiles', 'desktop'))
})
