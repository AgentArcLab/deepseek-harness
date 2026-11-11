/** The Desktop's pnpm must not delegate to a manager pinned in a plugin profile. */
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { desktopPackageManager } from '../src/package-manager.ts'

it('runs the bundled pnpm even when the profile pins a different major', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'desktop-bundled-pnpm-'))
  onTestFinished(() => { rmSync(profile, { recursive: true, force: true }) })
  const bundled = fileURLToPath(new URL('../../desktop/node_modules/pnpm/', import.meta.url))
  const { version } = JSON.parse(readFileSync(join(bundled, 'package.json'), 'utf8')) as { version: string }
  const manifest = '{"name":"test-profile","private":true,"packageManager":"pnpm@10.33.2"}'
  writeFileSync(join(profile, 'package.json'), manifest)
  const invocation = desktopPackageManager(join(bundled, 'bin', 'pnpm.mjs'), bundled)
  const { stdout } = await promisify(execFile)(invocation.command, [...invocation.args, '--version'], {
    cwd: profile, env: { ...process.env, pnpm_config_offline: 'true', ...invocation.env }, timeout: 10_000,
  })
  expect(stdout.trim()).toBe(version)
  expect(readFileSync(join(profile, 'package.json'), 'utf8')).toBe(manifest)
})
