import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resolveDesktopWebPort } from '../src/listen-port.ts'

it('preserves the existing profile defaults when no explicit port is configured', () => {
  expect(resolveDesktopWebPort(join('profiles', 'desktop'), {})).toBe(0)
  expect(resolveDesktopWebPort(join('profiles', 'desktop-agentkit-studio'), {})).toBe(0)
})

it.each(['0', '1', '19387', '65535', ' 3210 '])('uses the explicitly configured listen port %s', (value) => {
  expect(resolveDesktopWebPort(join('profiles', 'desktop'), { DSH_DESKTOP_WEB_PORT: value })).toBe(Number(value))
})

it.each(['', ' ', '-1', '65536', '1.5', 'NaN', '0x50', '1e3'])('rejects an invalid listen port before starting the profile: %j', (value) => {
  expect(() => resolveDesktopWebPort(join('profiles', 'desktop'), { DSH_DESKTOP_WEB_PORT: value })).toThrow('DSH_DESKTOP_WEB_PORT')
})
