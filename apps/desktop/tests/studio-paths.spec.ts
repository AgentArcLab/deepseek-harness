import { expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const sharedHome = join(tmpdir(), 'studio-paths-shared-dsh')
import { resolveDesktopPaths } from '../src/paths.ts'
it('Studio isolates plugin state while retaining the DSH home', () => {
  expect(resolveDesktopPaths(sharedHome, 'AgentKit Studio')).toEqual({
    profile: join(sharedHome, 'profiles', 'desktop-agentkit-studio'),
    lock: join(sharedHome, 'profiles', 'desktop-agentkit-studio', 'lock'),
  })
  expect(resolveDesktopPaths(sharedHome).profile).toBe(join(sharedHome, 'profiles', 'desktop'))
  expect(resolveDesktopPaths(sharedHome, 'DeepSeek Harness').profile).toBe(join(sharedHome, 'profiles', 'desktop'))
})
