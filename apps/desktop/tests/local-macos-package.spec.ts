import { expect, it } from 'vitest'
import { parseDesktopPackageInvocation } from '../scripts/package-target.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

it('explicit local macOS builds require neither release credentials nor an update feed', () => {
  expect(parseDesktopPackageInvocation(['mac-arm64', '--unsigned'], 'darwin', 'arm64').unsigned).toBe(true)
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.kingsoftcloud.agentkit-studio.local',
    DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64', DSH_DESKTOP_UNSIGNED: '1',
  }, 'darwin', 'arm64')
  expect(config.mac.identity).toBeNull()
  expect(config.mac.forceCodeSigning).toBe(false)
  expect(config.artifactName).toContain('-unsigned')
  expect(config.publish).toBeNull()
  expect(config.extraMetadata).toMatchObject({ dshMandatoryUpdatePolicy: undefined })
})
