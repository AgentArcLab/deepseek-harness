/** Desktop update channel identifier shared across local settings, coordinator, and IPC. */
import type { DesktopUpdatePreferences } from './settings-file.ts'

/** Update channel identifier (`stable` or `nightly`). */
export type DesktopUpdateChannel = DesktopUpdatePreferences['channel']

/**
 * Resolve the distribution's default before a user selects an update channel.
 * @param manifest - Packaged desktop manifest written by the installer build.
 * @returns The packaged channel for Studio distributions, or the Harness stable default.
 */
export function resolveDesktopDefaultUpdateChannel(manifest: unknown): DesktopUpdateChannel {
  if (typeof manifest === 'object' && manifest !== null
    && 'dshDesktopAppId' in manifest && manifest.dshDesktopAppId === 'com.kingsoftcloud.agentkit-studio'
    && 'dshDesktopUpdateChannel' in manifest && manifest.dshDesktopUpdateChannel === 'nightly') {
    return 'nightly'
  }
  return 'stable'
}
