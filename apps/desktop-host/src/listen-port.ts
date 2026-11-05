/** Resolve the Desktop web server port before profile startup. */

/**
 * Select the configured port or preserve the profile's existing default.
 * @param projectDir - Managed Desktop profile directory.
 * @param env - Process environment containing an optional DSH_DESKTOP_WEB_PORT.
 * @returns An integer TCP port; zero requests an available port from the OS.
 * @throws When the configured value is not a decimal integer from 0 through 65535.
 */
export function resolveDesktopWebPort(_projectDir: string, env: NodeJS.ProcessEnv = process.env): number {
  const configured = env.DSH_DESKTOP_WEB_PORT
  if (configured === undefined) return 0
  const value = configured.trim()
  const port = Number(value)
  if (!/^[0-9]+$/.test(value) || !Number.isInteger(port) || port > 65535) {
    throw new Error('DSH_DESKTOP_WEB_PORT must be a decimal integer from 0 through 65535')
  }
  return port
}
