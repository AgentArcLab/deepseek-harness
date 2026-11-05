/** Package terminal launch scripts that reuse the installed Electron runtime. */

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Placeholder replaced with the packaged application's executable name. */
const executablePlaceholder = '@DSH_DESKTOP_EXECUTABLE@'

/**
 * Copy the platform launcher into the application's public command directory.
 * The launcher starts the executable this product build ships, not the upstream default name.
 * @param destination - Physical runtime/cli directory prepared for the application.
 * @param platform - Target Desktop operating system.
 */
export function prepareDesktopCli(destination: string, platform: 'darwin' | 'win32' | 'linux'): void {
  const name = platform === 'win32' ? 'dsh.cmd' : 'dsh'
  const command = join(destination, 'bin', name)
  const executable = process.env.DSH_DESKTOP_PRODUCT_NAME?.trim() || 'DeepSeek Harness'
  const template = readFileSync(join(import.meta.dirname, '..', 'cli', name), 'utf8')
  mkdirSync(join(destination, 'bin'), { recursive: true })
  writeFileSync(command, template.replaceAll(executablePlaceholder, executable))
  if (platform !== 'win32') chmodSync(command, 0o755)
}
