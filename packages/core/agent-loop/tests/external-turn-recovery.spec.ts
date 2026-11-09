import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop, { type TurnInput } from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId, SessionSeq, buildSessionHeader, interruptedTurnClosers, openExternalTurn, parseExternalTurnOwnership } from '@deepseek-ai/dsh-session'
import type { ExternalTurnOwnership, SessionEvent } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockAdapter, textResponse } from './mock-adapter.ts'

const contexts: Context[] = [], directories: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})
const ownership: ExternalTurnOwnership = { contract: 'dsh.external-turn/v1', turn: 1, engine: 'fixture-engine/v1', binding: '{"originalRun":"run-1"}' }
const seed: SessionEvent[] = [
  { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
  { type: 'turn/owner', seq: SessionSeq(1), time: 2, data: ownership },
  { type: 'step/start', seq: SessionSeq(2), time: 3, data: { turn: 1, step: 1 } },
]
const send = (agent: Agent, text: string) => { agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })) }
async function harness(root?: string) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (root) await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, {})
  const adapter = new MockAdapter([textResponse('next default turn')])
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.logger.error = vi.fn()
  return { ctx, adapter }
}
async function restored() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-owned-resume-')); directories.push(root)
  const first = await harness(root), id = SessionId('owned-recovery')
  const writer = await first.ctx.sessionPersistence.create(buildSessionHeader(id))
  await writer.append(seed); await writer.close(); await first.ctx.fiber.dispose()
  const second = await harness(root)
  const handle = await second.ctx.agents.resume({ resumeSessionId: id, agentOptions: { provider: 'mock', model: 'mock' } })
  return { ...second, agent: handle.agent, handle }
}

it('owns one whole turn durably and parks queued work after engine failure without default fallback', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('owned-live'), agentOptions: { provider: 'mock', model: 'mock' } })
  const requests = vi.fn(); ctx.on('agent/request', async (_p, next) => { requests(); return next() })
  agent.ctx.on('agent/execute-turn', async () => {
    const seq = agent.externalTurns!.claim(ownership)
    expect(agent.externalTurns!.claim(ownership)).toBe(seq)
    expect(() => agent.externalTurns!.claim({ ...ownership, binding: 'replacement' })).toThrow(expect.objectContaining({ code: 'owner_mismatch' }))
    throw Error('engine stopped without a committed ending')
  })
  send(agent, 'original task'); await agent.whenIdle()
  send(agent, 'queued after failure'); await agent.whenIdle()
  expect(agent.externalTurns!.pending()).toEqual(ownership)
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end')).toHaveLength(0)
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(agent.inbox.nextTurn).toHaveLength(1); expect(requests).not.toHaveBeenCalled()
})

it('refuses ownership after a default step has started and refuses a claimed engine falling through', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('no-late-owner'), agentOptions: { provider: 'mock', model: 'mock' } })
  ctx.on('agent/request', async (_p, next) => {
    expect(() => agent.externalTurns!.claim(ownership)).toThrow(expect.objectContaining({ code: 'turn_already_started' }))
    return next()
  })
  send(agent, 'default task'); await agent.whenIdle()
  expect(agent.externalTurns!.pending()).toBeNull()
  expect(() => agent.externalTurns!.claim(ownership)).toThrow(expect.objectContaining({ code: 'turn_not_open' }))
  const listener = agent.ctx.on('agent/execute-turn', async ({ turn }, next) => {
    agent.externalTurns!.claim({ ...ownership, turn }); return next()
  })
  send(agent, 'claimed then delegated'); await agent.whenIdle(); listener()
  expect(agent.externalTurns!.pending()?.turn).toBe(2)
  expect(agent.session.snapshotEvents().filter(e => e.type === 'assistant/message')).toHaveLength(1)
})

it('read-only SessionData and an adopted writable session preserve the same external owner', async () => {
  const { ctx, agent, handle } = await restored()
  const id = agent.id
  await handle.dispose()
  const snapshot = await ctx.sessionData.open(id, { mode: 'read' })
  const events = await snapshot.readEvents()
  expect(openExternalTurn(events)).toEqual(ownership)
  expect(events.some(event => event.type === 'turn/end')).toBe(false)
  const writable = await ctx.sessionData.open(id, { mode: 'write' })
  const adopted = await ctx.agents.createFromData(writable, { mode: 'restore' })
  expect(adopted.agent.externalTurns!.pending()).toEqual(ownership)
  expect((await adopted.agent.session.readEvents()).some(event => event.type === 'turn/end')).toBe(false)
})

it('an expired Agent handle cannot claim, restart or resume after ownership has moved', async () => {
  const { agent, handle } = await restored()
  const external = agent.externalTurns!
  await handle.dispose()
  const execute = vi.fn(async () => ({ reason: { kind: 'completed' as const } }))
  expect(() => external.claim(ownership)).toThrow('lifecycle disposed')
  await expect(external.start!(async () => ownership, execute)).rejects.toThrow('lifecycle disposed')
  await expect(external.resume(ownership.engine, execute)).rejects.toThrow('lifecycle disposed')
  expect(execute).not.toHaveBeenCalled()
})

it('cold JSONL resume preserves the exact delegated tail and keeps ordinary repair and fork closure explicit', async () => {
  const { agent } = await restored()
  expect(agent.session.snapshotEvents().slice(0, seed.length)).toEqual(seed)
  expect(agent.session.snapshotEvents().slice(seed.length).map(event => event.type)).toEqual(['session/end-seed'])
  expect(agent.externalTurns!.pending()).toEqual(ownership)
  const copy = agent.externalTurns!.pending()!
  expect(copy).not.toBe(agent.externalTurns!.pending())
  expect(agent.externalTurns!.pending()).toEqual(ownership)
  expect(interruptedTurnClosers(seed).map(e => e.type)).toEqual(['step/end', 'turn/end'])
  expect(interruptedTurnClosers(seed, { preserveExternalTurn: true })).toEqual([])
  expect(openExternalTurn([...seed, ...interruptedTurnClosers(seed)])).toBeNull()
})

it('resumes the original turn once, uses scoped pre-step input and releases queued turns only after commit', async () => {
  const { ctx, agent } = await restored()
  const before = agent.session.snapshotEvents(), steps: number[] = []
  await expect(agent.externalTurns!.resume('foreign', async () => ({ reason: { kind: 'completed' } })))
    .rejects.toMatchObject({ code: 'owner_mismatch' })
  expect(agent.session.snapshotEvents()).toEqual(before)
  send(agent, 'follow-up after original recovery')
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start')).toHaveLength(1)
  agent.ctx.on('agent/pre-step', async ({ step }, next) => { steps.push(step); return next() })
  let retained: ((step: number) => Promise<TurnInput>) | undefined
  const ending = await agent.externalTurns!.resume(ownership.engine, async (payload) => {
    expect(ctx.agents.requireInitiator()).toBe(agent)
    expect(payload.ownership).toEqual(ownership); expect(payload.turn).toBe(1)
    retained = payload.prepareInput
    agent.inject(createUserMessage({ content: [{ type: 'text', text: 'steering for original run' }], source: { kind: 'user' } }))
    const next = await payload.prepareInput(2)
    expect(next.kind).toBe('enter')
    if (next.kind === 'enter') expect(next.messages[0]?.content).toEqual([{ type: 'text', text: 'steering for original run' }])
    agent.session.append('step/end', { turn: 1, step: 1 })
    return { reason: { kind: 'completed' } }
  })
  expect(ending.reason.kind).toBe('completed')
  await expect(retained!(3)).rejects.toThrow('already settled')
  await agent.whenIdle()
  expect(steps).toEqual([2, 1]); expect(agent.externalTurns!.pending()).toBeNull()
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start').map(e => e.data.turn)).toEqual([1, 2])
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end').map(e => e.data.turn)).toEqual([1, 2])
  expect(ctx.agents.get(agent.id)).toBe(agent)
})

it('failed recovery remains open, competing recovery is rejected and cancellation waits for the original executor', async () => {
  const { agent } = await restored()
  await expect(agent.externalTurns!.resume(ownership.engine, async () => { throw Error('reconciliation unavailable') })).rejects.toThrow('reconciliation unavailable')
  expect(agent.externalTurns!.pending()).toEqual(ownership)
  const entered = Promise.withResolvers<true>()
  const release = Promise.withResolvers<true>()
  const running = agent.externalTurns!.resume(ownership.engine, async ({ signal }) => {
    entered.resolve(true); await release.promise; expect(signal.aborted).toBe(true)
    return { reason: { kind: 'completed' } }
  })
  await entered.promise
  await expect(agent.externalTurns!.resume(ownership.engine, async () => ({ reason: { kind: 'completed' } }))).rejects.toMatchObject({ code: 'agent_busy' })
  agent.cancel({ kind: 'user' }, { keepInbox: true })
  let idle = false; const idleWait = agent.whenIdle().then(() => { idle = true })
  await Promise.resolve(); expect(idle).toBe(false)
  release.resolve(true); expect(await running).toEqual({ reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await idleWait; expect(agent.externalTurns!.pending()).toBeNull()
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end')).toHaveLength(1)
  await expect(agent.externalTurns!.resume(ownership.engine, async () => ({ reason: { kind: 'completed' } }))).rejects.toMatchObject({ code: 'turn_not_open' })
})

it('rejects unknown or conflicting durable owner records instead of silently applying ordinary repair', () => {
  for (const data of [{ ...ownership, contract: 'future/v2' }, { ...ownership, turn: 2 }, { ...ownership, extra: true }])
    expect(() => parseExternalTurnOwnership(data, 1)).toThrow(expect.objectContaining({ code: 'invalid_ownership' }))
  expect(() => openExternalTurn([...seed, { type: 'turn/owner', seq: SessionSeq(3), time: 4, data: { ...ownership, binding: 'changed' } }]))
    .toThrow(expect.objectContaining({ code: 'owner_mismatch' }))
  expect(() => openExternalTurn([...seed, { type: 'turn/start', seq: SessionSeq(3), time: 4, data: { turn: 2 } }]))
    .toThrow(expect.objectContaining({ code: 'owner_mismatch' }))
  expect(() => openExternalTurn([seed[0]!, seed[2]!, seed[1]!]))
    .toThrow(expect.objectContaining({ code: 'turn_already_started' }))
})

it('reentrant cancellation before recovery execution does not invoke the engine', async () => {
  const { agent } = await restored(), execute = vi.fn(async () => ({ reason: { kind: 'completed' as const } }))
  agent.ctx.on('agent/status', ({ status }) => { if (status === 'running') agent.cancel({ kind: 'user' }, { keepInbox: true }) })
  await expect(agent.externalTurns!.resume(ownership.engine, execute)).rejects.toMatchObject({ kind: 'user' })
  expect(execute).not.toHaveBeenCalled(); expect(agent.externalTurns!.pending()).toEqual(ownership)
})
