import { SHIPPED_LOCALE_IDS } from '../../../scripts/shipped-locales.ts'
import { expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

const env = { DSH_DESKTOP_APP_ID: 'com.example.studio.local', DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64', DSH_DESKTOP_UNSIGNED: '1' }
it('product builds use the supplied icon in the macOS bundle and bundled resources', () => {
  const config = createElectronBuilderConfig({ ...env, DSH_CLIENT_TITLE: 'AgentKit Studio', DSH_DESKTOP_PRODUCT_ICON: '/tmp/studio-icon.png' }, 'darwin', 'arm64')
  expect(config.productName).toBe('AgentKit Studio')
  expect(config.mac.icon).toBe('/tmp/studio-icon.png')
  expect(config.asarUnpack).toContain('**/@openai/codex*/**/*')
  expect(config.extraResources).toContainEqual({ from: '/tmp/studio-icon.png', to: 'icon.png' })
  expect(config.mac.extendInfo).toMatchObject({
    CFBundleLocalizations: SHIPPED_LOCALE_IDS.map(id => id === 'zh' ? 'zh_CN' : id),
    NSMicrophoneUsageDescription: 'AgentKit Studio uses your microphone to transcribe speech into message drafts.',
  })
})
it('uses the supplied product icon for the Windows bundle', () => {
  const config = createElectronBuilderConfig({
    ...env, DSH_DESKTOP_TARGET_PLATFORM: 'win32', DSH_DESKTOP_TARGET_ARCH: 'x64',
    DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: JSON.stringify({ allowedAuthOrigins: ['https://login.example.com'] }),
    DSH_CLIENT_TITLE: 'AgentKit Studio', DSH_DESKTOP_PRODUCT_ICON: '/tmp/studio-icon.png',
  }, 'win32', 'x64')
  expect(config.win.icon).toBe('/tmp/studio-icon.png')
  expect(config.extraResources).toContainEqual({ from: '/tmp/studio-icon.png', to: 'icon.png' })
})
it('ordinary DSH builds keep the official icon and name', () => {
  const config = createElectronBuilderConfig(env, 'darwin', 'arm64')
  expect(config.productName).toBe('DeepSeek Harness')
  expect(config.mac.icon).toBe(fileURLToPath(new URL('../resources/icon-macos.png', import.meta.url)))
})

it('packages Studio telemetry only from an explicit resource input', () => {
  const studio = createElectronBuilderConfig({
    ...env, DSH_CLIENT_TITLE: 'AgentKit Studio', DSH_STUDIO_TELEMETRY_RESOURCES: '/tmp/studio-telemetry',
  }, 'darwin', 'arm64')
  expect(studio.extraResources).toContainEqual({ from: '/tmp/studio-telemetry', to: 'studio-telemetry' })
  const official = createElectronBuilderConfig(env, 'darwin', 'arm64')
  expect(official.extraResources).not.toContainEqual({ from: '/tmp/studio-telemetry', to: 'studio-telemetry' })
})

it('Studio owns its Electron identity without migrating DSH state', () => {
  const windows = {
    ...env,
    DSH_DESKTOP_APP_ID: 'com.kingsoftcloud.agentkit-studio',
    DSH_DESKTOP_TARGET_PLATFORM: 'win32',
    DSH_DESKTOP_TARGET_ARCH: 'x64',
    DSH_CLIENT_TITLE: 'AgentKit Studio',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_UPDATE_ORIGIN: 'https://studio-updates.example.com',
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://updates.example.com',
  }
  expect(createElectronBuilderConfig(windows, 'win32', 'x64').extraMetadata.name).toBe('agentkit-studio-desktop')

  const darwin = createElectronBuilderConfig({
    ...env,
    DSH_DESKTOP_APP_ID: 'com.kingsoftcloud.agentkit-studio',
    DSH_CLIENT_TITLE: 'AgentKit Studio',
  }, 'darwin', 'arm64')
  expect(darwin.appId).toBe('com.kingsoftcloud.agentkit-studio')
  expect(darwin.productName).toBe('AgentKit Studio')
  expect(darwin.extraMetadata.name).toBe('agentkit-studio-desktop')
  expect(darwin.mac.extendInfo).not.toHaveProperty('CFBundleName')

  expect(createElectronBuilderConfig(env, 'darwin', 'arm64').extraMetadata.name).toBeUndefined()
  const officialWindows = createElectronBuilderConfig({
    ...env,
    DSH_DESKTOP_TARGET_PLATFORM: 'win32',
    DSH_DESKTOP_TARGET_ARCH: 'x64',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'test',
    DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://updates.example.com',
    DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: JSON.stringify({ allowedAuthOrigins: ['https://login.example.com'] }),
  }, 'win32', 'x64')
  expect(officialWindows.extraMetadata.name).toBeUndefined()
})
