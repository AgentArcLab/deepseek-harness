/** Keep the official updater cache consistent after an explicitly full Studio release. */
import { rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

/**
 * Remove only stale indexes after the real native full-download event. The
 * next native differential download fetches its versioned published blockmap.
 * ZIPs, signatures, validation and installation remain native-owned.
 * @param event Native downloaded event, including feed metadata.
 * @param options Platform override for filesystem tests.
 * @returns Whether the full-release cache cleanup was requested.
 */
export function discardFullUpdateBlockmaps(event: unknown, { platform = process.platform }: { platform?: string } = {}): boolean {
  if (platform !== 'darwin' || !event || typeof event !== 'object' || Array.isArray(event)) return false
  const info = event as Record<string, unknown>
  if (info.agentkitUpdateMode !== 'full') return false
  const file = info.downloadedFile
  if (typeof file !== 'string' || !isAbsolute(file) || !file.endsWith('.zip')
    || basename(dirname(file)) !== 'pending'
    || !basename(dirname(dirname(file))).endsWith('-updater')) {
    throw new Error('Full-update cache cleanup requires a native updater download path')
  }
  const pending = dirname(file), cache = dirname(pending)
  // AppUpdater copies the pending map after dispatch; clear both before its check.
  rmSync(join(cache, 'current.blockmap'), { force: true })
  rmSync(join(pending, 'current.blockmap'), { force: true })
  return true
}
