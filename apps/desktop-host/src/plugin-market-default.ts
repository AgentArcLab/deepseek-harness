/** Desktop release defaults persisted through the official plugin market settings. */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readProfileManifest, type ProfileManifest } from '@deepseek-ai/dsh-app-boot'

interface PluginMarket {
  listIndexes(): { readonly url: string }[]
  setIndexes(urls: string[]): Promise<void>
}

/**
 * Put the packaged index first once per Desktop version and URL for this profile.
 * @param runtimeDir - The installation's sealed runtime directory.
 * @param profileDir - The user's external Desktop profile.
 * @param market - Plugin market service from the fully booted profile.
 */
export async function applyDefaultPluginIndex(
  runtimeDir: string, profileDir: string, market: PluginMarket | undefined,
): Promise<void> {
  if (market === undefined) return
  const runtime = readProfileManifest('dsh desktop', runtimeDir) as ProfileManifest & {
    dsh?: { profile?: { defaultPluginIndexUrl?: unknown } }
  }
  const version = runtime.version
  const url = runtime.dsh?.profile?.defaultPluginIndexUrl
  if (typeof url !== 'string' || url === '' || typeof version !== 'string') return
  const parsed = URL.parse(url)
  if (parsed === null || parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== ''
    || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Desktop default plugin index must be an absolute HTTPS URL without credentials, query, or fragment')
  }
  const defaultUrl = parsed.href

  const marker = join(profileDir, 'desktop-default-plugin-index.json')
  const previous = await readFile(marker, 'utf8')
    .then(text => JSON.parse(text) as { url?: unknown; version?: unknown } | null)
    .catch((error: unknown) => {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      return null
    })
  if (previous?.url === defaultUrl && previous.version === version) return

  const indexes = new Map([[defaultUrl, defaultUrl]])
  for (const { url: existing } of market.listIndexes()) {
    const key = URL.parse(existing)?.href ?? existing
    // Keep the first position, preferring a canonical spelling when both exist.
    if (!indexes.has(key) || existing === key) indexes.set(key, existing)
  }
  await market.setIndexes([...indexes.values()])
  // An interrupted or failed settings write must remain eligible on the next launch.
  await writeFile(marker, `${JSON.stringify({ url: defaultUrl, version })}\n`, { mode: 0o600 })
}
