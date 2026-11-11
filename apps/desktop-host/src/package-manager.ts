/** Select the Desktop installation's own pnpm for all plugin operations. */
import { delimiter } from 'node:path'
import type { ProfilePnpmInvocation } from '@deepseek-ai/dsh-app-boot'

/** Construct the invocation shared by the Desktop Host and its installed CLI.
 * @param pnpm Entry of the bundled pnpm distribution.
 * @param nodeBin Directory of Desktop's private Node launchers.
 * @returns An invocation that cannot delegate to a profile-pinned pnpm.
 */
export function desktopPackageManager(pnpm: string, nodeBin: string): ProfilePnpmInvocation {
  return {
    command: process.execPath,
    args: ['--expose-internals', pnpm],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
      PATH: `${nodeBin}${delimiter}${process.env.PATH ?? ''}`,
      pnpm_config_pm_on_fail: 'ignore',
    },
    repairProfile: true,
  }
}
