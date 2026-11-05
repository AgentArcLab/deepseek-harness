/** Filesystem ownership for the Electron-managed desktop installation. */

import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve every Electron-owned path without changing the shared data roots.
 * @param dshHome - Harness home shared with npm-installed dsh.
 * @param productName - Installed product name; the official Harness build leaves this unset.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(dshHome: string = resolveDshHome(),
  productName = process.env.DSH_DESKTOP_PRODUCT_NAME?.trim()): DesktopPaths {
  // Only the plugin profile is product-owned. Sessions and credentials retain the shared DSH home.
  const profileName = productName === 'AgentKit Studio' ? 'desktop-agentkit-studio' : 'desktop'
  return {
    profile: join(dshHome, 'profiles', profileName),
    lock: join(dshHome, 'profiles', profileName, 'lock'),
  }
}
