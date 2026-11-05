/** Exercise the signed Windows app at an install-sized path, away from deep build directories. */
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Preserve the complete assembled app; archive integrity and signatures are checked by the caller.
 * @template T
 * @param {string} application Assembled Windows app directory.
 * @param {(directory: string) => Promise<T>} action Actual signed-runtime acceptance.
 * @returns {Promise<T>} Acceptance result after teardown.
 */
export async function withWindowsSmokeApplication(application, action) {
  // Windows TEMP can use an 8.3 alias while runtime peer resolution uses its long path.
  // Pass one canonical installation path to Electron so module identities remain shared.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-app-')))
  try {
    const installed = join(root, 'app')
    // LibreOffice's native directory enumeration still observes MAX_PATH.
    // The isolated source/build path can exceed that limit even though a normal install does not.
    await cp(application, installed, { recursive: true, force: false, errorOnExist: true })
    return await action(installed)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
