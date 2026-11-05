import { expect, it } from 'vitest'
import { needsWelcome } from '../src/welcome-api.ts'

it('Studio product setup does not require a DeepSeek credential and leaves official onboarding intact', () => {
  expect(needsWelcome({ loggedIn: false, hasApiKey: false }, ['@kingsoftcloud/agentkit-studio'])).toBe(false)
  expect(needsWelcome({ loggedIn: false, hasApiKey: false })).toBe(true)
  expect(needsWelcome({ loggedIn: false, hasApiKey: true })).toBe(false)
})
