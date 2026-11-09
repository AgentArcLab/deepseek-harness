import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

it('a Loader-composed external engine produces one durable turn without a default model route', async () => {
  const configPath = fileURLToPath(new URL('./fixtures/external-turn/cordis.yml', import.meta.url))
  let persisted = ''
  async function readLogs(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await readLogs(path)
      else if (entry.name.endsWith('.jsonl')) persisted += await readFile(path, 'utf8')
    }
  }
  const result = await runLoaderSmoke({
    label: 'external whole-turn engine', tempDirPrefix: 'dsh-external-turn-',
    binScript: fileURLToPath(new URL('./fixtures/external-turn/driver.ts', import.meta.url)),
    configPath, tsconfigPath: fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url)),
    mode: 'src', sourceImport: 'tsx/esm',
    inspect: async cwd => readLogs(join(cwd, '.sessions')),
  })
  const report = JSON.parse(result.stdout.trim()) as {
    result: { output: string; usage: { inputTokens: number; outputTokens: number } }
    events: { type: string; data: object }[]
  }
  expect(report.result).toMatchObject({ output: 'External engine completed.', usage: { inputTokens: 3, outputTokens: 4 } })
  expect(report.events.filter(event => event.type === 'turn/start')).toHaveLength(1)
  expect(report.events.filter(event => event.type === 'turn/end')).toEqual([{ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }])
  expect(persisted).toContain('External engine completed.')
  expect(persisted).toContain('"type":"turn/end"')
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
