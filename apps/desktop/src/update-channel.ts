/** Desktop update channel identifier shared across local settings, coordinator, and IPC. */
import type { DesktopUpdatePreferences } from './settings-file.ts'

/** Update channel identifier (`stable`, `develop` or `nightly`). */
export type DesktopUpdateChannel = DesktopUpdatePreferences['channel']

/**
 * Resolve the installer channel before the user makes an explicit selection.
 * @param manifest - Packaged desktop manifest written by the installer build.
 * @returns The distribution default without granting nightly unlock eligibility.
 */
export function resolveDesktopDefaultUpdateChannel(manifest: unknown): DesktopUpdateChannel {
  if (typeof manifest !== 'object' || manifest === null || !('dshDesktopUpdateChannel' in manifest)) return 'stable'
  if (manifest.dshDesktopUpdateChannel === 'develop') return 'develop'
  if (manifest.dshDesktopUpdateChannel === 'nightly' && 'dshDesktopAppId' in manifest
    && manifest.dshDesktopAppId === 'com.kingsoftcloud.agentkit-studio') return 'nightly'
  return 'stable'
}
