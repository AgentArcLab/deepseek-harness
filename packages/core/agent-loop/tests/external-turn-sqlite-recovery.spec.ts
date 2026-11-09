import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ExternalTurnOwnership } from '@deepseek-ai/dsh-session'
import * as SqliteSessionPersistence from '@deepseek-ai/dsh-session-persistence-sqlite'
import { MockAdapter, textResponse } from './mock-adapter.ts'

const contexts: Context[] = [], directories: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

const ownership: ExternalTurnOwnership = {
  contract: 'dsh.external-turn/v1', turn: 1, engine: 'sqlite-fixture/v1', binding: '{"run":"original"}',
}

async function harness(root: string) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SqliteSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('ordinary fallback must not run')]))
  ctx.logger.error = vi.fn()
  return ctx
}

function storedRows(root: string, id: SessionId): { seq: number; type: string; data: unknown }[] {
  const db = new DatabaseSync(join(root, '.segments', 'sessions.sqlite'), { readOnly: true })
  try {
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 3 })
    return db.prepare(`SELECT seq, type, data FROM session_events
      WHERE session_id = ? AND type IN ('turn/start', 'turn/owner', 'turn/end') ORDER BY seq`).all(id)
      .map(row => ({ seq: Number(row.seq), type: String(row.type), data: JSON.parse(String(row.data)) as unknown }))
  } finally { db.close() }
}

it('stores ownership as a real SQLite event row and cold-resumes only its original turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-external-sqlite-')); directories.push(root)
  const id = SessionId('external-sqlite-owned')
  const first = await harness(root)
  const { agent } = await first.agents.create({ sessionId: id, agentOptions: { provider: 'mock', model: 'mock' } })
  await expect(agent.externalTurns!.start!(async () => ownership, async () => {
    throw Error('engine stopped before a durable ending')
  })).rejects.toThrow('engine stopped before a durable ending')
  await first.sessions.flush(agent.session)
  expect(storedRows(root, id)).toEqual([
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'turn/owner', data: ownership },
  ])
  await first.fiber.dispose()

  const second = await harness(root)
  const restored = await second.agents.resume({ resumeSessionId: id, agentOptions: { provider: 'mock', model: 'mock' } })
  expect(restored.agent.externalTurns!.pending()).toEqual(ownership)
  expect(storedRows(root, id).filter(event => event.type === 'turn/end')).toEqual([])
  await restored.agent.externalTurns!.resume(ownership.engine, async ({ turn }) => {
    expect(turn).toBe(1)
    return { reason: { kind: 'completed' } }
  })
  await restored.agent.whenIdle()
  expect(storedRows(root, id)).toEqual([
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'turn/owner', data: ownership },
    { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ])
})
