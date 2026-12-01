import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop, { type TurnInput } from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId, SessionSeq, interruptedTurnClosers, parseExternalTurnOwnership } from '@deepseek-ai/dsh-session'
import type { ExternalTurnOwnership, SessionEvent } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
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

const ownership = (turn: number): ExternalTurnOwnership => ({
  contract: 'dsh.external-turn/v1', turn, engine: 'fixture-engine/v1', binding: '{"admission":"idle-start"}',
})
const send = (agent: Agent, text: string) => {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
}

async function harness(root?: string) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (root) await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  const adapter = new MockAdapter([textResponse('default turn')])
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.logger.error = vi.fn()
  return { ctx, adapter }
}

async function restored(events: SessionEvent[]) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-idle-start-')); directories.push(root)
  const first = await harness(root), id = SessionId('idle-start-recovery')
  const detached = first.ctx.sessions.prepare(id)
  const writer = await first.ctx.sessionPersistence.create(detached.header)
  await writer.append(events); await writer.close(); await first.ctx.fiber.dispose()
  const second = await harness(root)
  const handle = await second.ctx.agents.resume({ resumeSessionId: id, agentOptions: { provider: 'mock', model: 'mock' } })
  return { ...second, agent: handle.agent, handle }
}

/** A trusted-Host prepare that returns the fixture ownership for the given turn. */
const prepare = (expectedTurn: number) => async ({ turn, signal }: { turn: number; signal: AbortSignal }) => {
  expect(turn).toBe(expectedTurn)
  signal.throwIfAborted()
  return ownership(turn)
}

/** Build an execute that admits one user message and one structured assistant message with pinned usage. */
function runExecute(agent: Agent, text = 'idle engine completed') {
  return async (payload: {
    ownership: ExternalTurnOwnership
    turn: number
    signal: AbortSignal
    prepareInput: (step: number) => Promise<TurnInput>
  }) => {
    payload.signal.throwIfAborted()
    agent.session.append('step/start', { turn: payload.turn, step: 1 })
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: payload.ownership.binding }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    agent.session.append('assistant/message', {
      turn: payload.turn, step: 1, stream: [], message: createAssistantMessage({
        content: [{ type: 'text', text }],
        source: { provider: 'external-fixture', model: 'fixture/v1' },
      }),
      usage: { inputTokens: 3, outputTokens: 4 },
    }, { surfaceOp: 'append' })
    agent.session.append('step/end', { turn: payload.turn, step: 1 })
    return { reason: { kind: 'completed' as const } }
  }
}

it('advertises the idle admission contract and start method on the public host', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-contract'), agentOptions: { provider: 'mock', model: 'mock' } })
  expect(agent.externalTurns!.idleAdmissionContract).toBe('dsh.external-turn-start/v1')
  expect(typeof agent.externalTurns!.start).toBe('function')
})

it('starts one whole turn from idle with no default request and a single durable boundary', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-happy'), agentOptions: { provider: 'mock', model: 'mock' } })
  const requests = vi.fn(); ctx.on('agent/request', async (_p, next) => { requests(); return next() })
  const ending = await agent.externalTurns!.start!(prepare(1), runExecute(agent))
  await agent.whenIdle()
  expect(ending.reason).toEqual({ kind: 'completed' })
  expect(requests).not.toHaveBeenCalled()
  const events = agent.session.snapshotEvents()
  expect(events.filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/end')).toHaveLength(1)
  expect(events.filter(e => e.type === 'step/start')).toHaveLength(1)
  expect(events.filter(e => e.type === 'step/end')).toHaveLength(1)
  expect(events.filter(e => e.type === 'user/message')).toHaveLength(1)
  expect(events.filter(e => e.type === 'assistant/message')).toHaveLength(1)
  expect(agent.externalTurns!.pending()).toBeNull()
  expect(agent.status).toBe('idle')
})

it('refuses to start when an owner is already recorded and leaves the log unchanged', async () => {
  // Seed a cold owned turn; the restored agent must refuse idle-start and keep
  // the log and the pending owner unchanged.
  const owned = await restored([
    { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    { type: 'turn/owner', seq: SessionSeq(1), time: 2, data: ownership(1) },
  ])
  const before = owned.agent.session.snapshotEvents()
  await expect(owned.agent.externalTurns!.start!(prepare(1), runExecute(owned.agent)))
    .rejects.toMatchObject({ code: 'agent_busy' })
  expect(owned.agent.session.snapshotEvents()).toEqual(before)
  expect(owned.agent.externalTurns!.pending()).toEqual(ownership(1))
})

it('refuses to start when a turn is already open without an owner', async () => {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  // Hang the model stream so a default turn stays open while the test runs.
  const adapter = new MockAdapter([{ hangAfter: textResponse('hanging') }])
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.logger.error = vi.fn()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-open-busy'), agentOptions: { provider: 'mock', model: 'mock' } })
  const started = Promise.withResolvers<undefined>()
  const released = Promise.withResolvers<undefined>()
  ctx.on('agent/execute-turn', async () => { started.resolve(undefined); await released.promise; return undefined })
  send(agent, 'open a default turn')
  await started.promise
  const before = agent.session.snapshotEvents()
  await expect(agent.externalTurns!.start!(prepare(2), runExecute(agent))).rejects.toMatchObject({ code: 'agent_busy' })
  expect(agent.session.snapshotEvents()).toEqual(before)
  released.resolve(undefined)
  // Abort the hanging model stream so the default turn closes and the agent idles.
  agent.cancel({ kind: 'user' })
  await agent.whenIdle()
})

it('refuses to start when input is queued and leaves the queue unchanged', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-queued'), agentOptions: { provider: 'mock', model: 'mock' } })
  // inject queues input without waking the driver, so the agent stays idle.
  agent.inject(createUserMessage({ content: [{ type: 'text', text: 'queued prompt' }], source: { kind: 'user' } }))
  const before = agent.session.snapshotEvents()
  await expect(agent.externalTurns!.start!(prepare(1), runExecute(agent))).rejects.toMatchObject({ code: 'agent_busy' })
  expect(agent.session.snapshotEvents()).toEqual(before)
  expect(agent.inbox.nextStep).toHaveLength(1)
})

it('refuses a competing start and a maintenance task while one is running', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-competing'), agentOptions: { provider: 'mock', model: 'mock' } })
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const start1 = agent.externalTurns!.start!(prepare(1), async () => { entered.resolve(undefined); await release.promise; return { reason: { kind: 'completed' } } })
  await entered.promise
  await expect(agent.externalTurns!.start!(prepare(1), runExecute(agent))).rejects.toMatchObject({ code: 'agent_busy' })
  // runMaintenance refuses synchronously while the idle-start owns the phase.
  expect(() => agent.runMaintenance(async () => 1)).toThrow(/already has active work/)
  release.resolve(undefined)
  await start1
  await agent.whenIdle()
})

it('reentrant cancellation before prepare does not invoke the engine and whenIdle resolves', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-cancel-prepare'), agentOptions: { provider: 'mock', model: 'mock' } })
  const executeFn = vi.fn(async () => ({ reason: { kind: 'completed' as const } }))
  // Cancel synchronously on the first running status transition, before prepare runs.
  let cancelled = false
  agent.ctx.on('agent/status', ({ status }) => {
    if (status === 'running' && !cancelled) { cancelled = true; agent.cancel({ kind: 'user' }, { keepInbox: true }) }
  })
  await expect(agent.externalTurns!.start!(prepare(1), executeFn)).rejects.toMatchObject({ kind: 'user' })
  expect(executeFn).not.toHaveBeenCalled()
  // The turn never opened (prepare was aborted before turn/start? No — turn/start is before prepare).
  // turn/start appended, so an unowned open turn must be closed once with aborted.
  const events = agent.session.snapshotEvents()
  expect(events.filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/end')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/end')[0]?.data).toMatchObject({ turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  expect(agent.externalTurns!.pending()).toBeNull()
  let idle = false
  await agent.whenIdle().then(() => { idle = true })
  expect(idle).toBe(true)
})

it('cancellation during execute reports the first cause and writes turn/end once', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-cancel-execute'), agentOptions: { provider: 'mock', model: 'mock' } })
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const ending = agent.externalTurns!.start!(prepare(1), async ({ signal }) => {
    entered.resolve(undefined); await release.promise; expect(signal.aborted).toBe(true)
    return { reason: { kind: 'completed' } }
  })
  await entered.promise
  agent.cancel({ kind: 'user' })
  let idle = false; const idleWait = agent.whenIdle().then(() => { idle = true })
  await Promise.resolve(undefined); expect(idle).toBe(false)
  release.resolve(undefined)
  expect(await ending).toEqual({ reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await idleWait
  const events = agent.session.snapshotEvents()
  expect(events.filter(e => e.type === 'turn/end')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/end')[0]?.data).toMatchObject({ turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  expect(agent.externalTurns!.pending()).toBeNull()
})

it('a failed owner keeps the open turn for cold resume on the same turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-idle-failed-owner-')); directories.push(root)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('recovery')]))
  ctx.logger.error = vi.fn()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-failed-owner'), agentOptions: { provider: 'mock', model: 'mock' } })
  await expect(agent.externalTurns!.start!(prepare(1), async () => { throw Error('engine unavailable') }))
    .rejects.toThrow('engine unavailable')
  expect(agent.externalTurns!.pending()).toEqual(ownership(1))
  // The open turn has a turn/start and a turn/owner but no turn/end.
  const liveEvents = agent.session.snapshotEvents()
  expect(liveEvents.filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(liveEvents.filter(e => e.type === 'turn/owner')).toHaveLength(1)
  expect(liveEvents.filter(e => e.type === 'turn/end')).toHaveLength(0)
  await ctx.fiber.dispose()
  // Cold reopen: the persisted tail preserves the owner for the same turn.
  const reopened = await restored([
    { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    { type: 'turn/owner', seq: SessionSeq(1), time: 2, data: ownership(1) },
  ])
  expect(reopened.agent.externalTurns!.pending()).toEqual(ownership(1))
  // Resume closes the same turn once and parks any queued work.
  const ending = await reopened.agent.externalTurns!.resume('fixture-engine/v1', async ({ ownership: own, turn }) => {
    expect(own).toEqual(ownership(1)); expect(turn).toBe(1)
    return { reason: { kind: 'completed' } }
  })
  expect(ending.reason).toEqual({ kind: 'completed' })
  expect(reopened.agent.externalTurns!.pending()).toBeNull()
})

it('queued human input stays parked after a failed owner and runs only after recovery', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-queued-after'), agentOptions: { provider: 'mock', model: 'mock' } })
  const requests = vi.fn(); ctx.on('agent/request', async (_p, next) => { requests(); return next() })
  const arrived = Promise.withResolvers<undefined>()
  // Release execute on the next microtask so the await expect can settle.
  queueMicrotask(() =>{  arrived.resolve(undefined) })
  // A followup that arrives during execute stays parked when the engine fails;
  // it must not downgrade to the default driver.
  await expect(agent.externalTurns!.start!(prepare(1), async () => {
    send(agent, 'queued after failure')
    await arrived.promise
    throw Error('engine unavailable')
  })).rejects.toThrow('engine unavailable')
  await agent.whenIdle()
  expect(requests).not.toHaveBeenCalled()
  expect(agent.inbox.nextTurn).toHaveLength(1)
  expect(agent.externalTurns!.pending()).toEqual(ownership(1))
  // A successful recovery closes the owned turn once, then releases the
  // queued prompt to a later ordinary turn through the default driver.
  await agent.externalTurns!.resume('fixture-engine/v1', async () => ({ reason: { kind: 'completed' } }))
  await agent.whenIdle()
  expect(requests).toHaveBeenCalledOnce()
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end').map(e => e.data.turn)).toEqual([1, 2])
})

it('wakes a queued follow-up after failed unowned admission closes durably', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-queued-unowned'), agentOptions: { provider: 'mock', model: 'mock' } })
  const admission = Promise.withResolvers<ExternalTurnOwnership>()
  const closing = Promise.withResolvers<undefined>()
  const durablyClosed = Promise.withResolvers<undefined>()
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
    closing.resolve(undefined)
    await durablyClosed.promise
    return flush(session)
  })
  const execute = vi.fn(runExecute(agent))
  const ending = agent.externalTurns!.start!(() => admission.promise, execute)
  const rejected = expect(ending).rejects.toThrow('admission refused')
  send(agent, 'queued during admission')
  admission.reject(Error('admission refused'))
  try {
    await closing.promise
    expect(agent.status).toBe('running')
    expect(agent.inbox.nextTurn).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start').map(e => e.data.turn)).toEqual([1])
  } finally { durablyClosed.resolve(undefined) }
  await rejected
  await agent.whenIdle()
  expect(execute).not.toHaveBeenCalled()
  expect(agent.externalTurns!.pending()).toBeNull()
  expect(agent.inbox.nextTurn).toHaveLength(0)
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end').map(e => [e.data.turn, e.data.reason.kind]))
    .toEqual([[1, 'error'], [2, 'completed']])
})

it('a retained prepareInput rejects after the turn settles', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-retained-prepare'), agentOptions: { provider: 'mock', model: 'mock' } })
  let retained: ((step: number) => Promise<TurnInput>) | undefined
  await agent.externalTurns!.start!(prepare(1), async ({ prepareInput }) => {
    retained = prepareInput
    agent.inject(createUserMessage({ content: [{ type: 'text', text: 'steering' }], source: { kind: 'user' } }))
    const next = await prepareInput(2)
    expect(next.kind).toBe('enter')
    return { reason: { kind: 'completed' } }
  })
  await agent.whenIdle()
  await expect(retained!(3)).rejects.toThrow('already settled')
})

it('refuses an ownership whose turn does not match the opened turn', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-wrong-turn'), agentOptions: { provider: 'mock', model: 'mock' } })
  await expect(agent.externalTurns!.start!(
    async ({ turn }) => ownership(turn + 1),  // wrong turn
    runExecute(agent),
  )).rejects.toMatchObject({ code: 'invalid_ownership' })
  // The unowned open turn is closed once with an error reason.
  const events = agent.session.snapshotEvents()
  expect(events.filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/end')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/owner')).toHaveLength(0)
  expect(agent.externalTurns!.pending()).toBeNull()
  // Restartable: a fresh start on the next turn succeeds.
  await expect(agent.externalTurns!.start!(prepare(2), runExecute(agent))).resolves.toEqual({ reason: { kind: 'completed' } })
})

it('parseExternalTurnOwnership rejects a contract mismatch for the idle-start admission', () => {
  expect(() => parseExternalTurnOwnership({ ...ownership(1), contract: 'dsh.external-turn-start/v1' }, 1))
    .toThrow(expect.objectContaining({ code: 'invalid_ownership' }))
  expect(() => parseExternalTurnOwnership({ contract: 'dsh.external-turn-start/v1', turn: 1, engine: 'x', binding: 'y' }, 1))
    .toThrow(expect.objectContaining({ code: 'invalid_ownership' }))
})

it('interrupted idle-start closers preserve the external owner for explicit recovery', () => {
  const seed: SessionEvent[] = [
    { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    { type: 'turn/owner', seq: SessionSeq(1), time: 2, data: ownership(1) },
    { type: 'step/start', seq: SessionSeq(2), time: 3, data: { turn: 1, step: 1 } },
  ]
  expect(interruptedTurnClosers(seed).map(e => e.type)).toEqual(['step/end', 'turn/end'])
  expect(interruptedTurnClosers(seed, { preserveExternalTurn: true })).toEqual([])
})

it('execute receives a detached ownership snapshot that a Host mutation after claim cannot change', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-detached'), agentOptions: { provider: 'mock', model: 'mock' } })
  let seen: ExternalTurnOwnership | undefined
  let returned: ExternalTurnOwnership | undefined
  await agent.externalTurns!.start!(
    async ({ turn, signal }) => {
      signal.throwIfAborted()
      returned = ownership(turn)
      return returned
    },
    async (payload) => {
      // Mutate the Host's returned object after the SDK validated and recorded
      // a detached snapshot; execute sees the snapshot, not the live object.
      Object.assign(returned!, { binding: '{"admission":"tampered"}' })
      seen = payload.ownership
      return { reason: { kind: 'completed' } }
    },
  )
  await agent.whenIdle()
  expect(seen).toEqual(ownership(1))
  expect(seen).not.toBe(returned)
  expect(returned!.binding).toBe('{"admission":"tampered"}')
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/owner')[0]?.data).toEqual(ownership(1))
})

it('JSONL orphan repair closes an unowned turn before the next ordinary turn', async () => {
  // Logical repair coverage; the Loader spec separately kills a live process.
  const root = await mkdtemp(join(tmpdir(), 'dsh-idle-kill-')); directories.push(root)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  ctx.logger.error = vi.fn()
  const id = SessionId('idle-kill')
  // Write the exact on-disk tail a kill mid-prepare leaves: a session header
  // followed by one turn/start and nothing else.
  const detached = ctx.sessions.prepare(id)
  const writer = await ctx.sessionPersistence.create(detached.header)
  await writer.append([{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }])
  await writer.close()
  await ctx.fiber.dispose()
  // Cold resume: the persisted log ends at an unowned turn/start.
  const ctx2 = new Context(); contexts.push(ctx2)
  await mountAgentLoopTestDependencies(ctx2)
  await ctx2.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx2.plugin(AgentLoop, { agents: [] })
  ctx2.llm.registerAdapter(['mock'], new MockAdapter([textResponse('recovered turn')]))
  ctx2.logger.error = vi.fn()
  const handle = await ctx2.agents.resume({ resumeSessionId: id, agentOptions: { provider: 'mock', model: 'mock' } })
  const events = handle.agent.session.snapshotEvents()
  // The orphaned turn/start received an interrupted turn/end (no owner, so the
  // resume path did not preserve it for external recovery).
  expect(events.filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/end')).toHaveLength(1)
  expect(events.filter(e => e.type === 'turn/end')[0]?.data).toMatchObject({ turn: 1, reason: { kind: 'interrupted' } })
  expect(handle.agent.externalTurns!.pending()).toBeNull()
  // The same stable id re-drives a fresh turn through the default driver.
  send(handle.agent, 'recovered turn')
  await handle.agent.whenIdle()
  const after = handle.agent.session.snapshotEvents()
  expect(after.filter(e => e.type === 'turn/end').map(e => (e.data as { turn: number }).turn)).toEqual([1, 2])
  expect(after.filter(e => e.type === 'assistant/message')).toHaveLength(1)
})

it('refuses idle admission while maintenance owns the agent', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-maintenance') })
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const maintenance = agent.runMaintenance(async () => { entered.resolve(undefined); await release.promise })
  await entered.promise
  expect(agent.status).toBe('idle')
  const before = agent.session.snapshotEvents()
  try {
    await expect(agent.externalTurns!.start!(prepare(1), runExecute(agent))).rejects.toMatchObject({ code: 'agent_busy' })
    expect(agent.session.snapshotEvents()).toEqual(before)
  } finally { release.resolve(undefined); await maintenance }
})

it('whenIdle waits for cancelled prepare and cancellation keeps its first cause', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-prepare-wait') })
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const execute = vi.fn(runExecute(agent))
  const starting = agent.externalTurns!.start!(async ({ turn }) => {
    entered.resolve(undefined); await release.promise; return ownership(turn)
  }, execute)
  // Observe the eventual rejection before cancelling; the gate owns settlement.
  const result = starting.catch((error: unknown) => error)
  await entered.promise
  agent.cancel({ kind: 'user' }); agent.cancel({ kind: 'disposed' })
  let idle = false; const waiting = agent.whenIdle().then(() => { idle = true })
  await Promise.resolve(undefined); expect(idle).toBe(false)
  release.resolve(undefined)
  expect(await result).toEqual({ kind: 'user' })
  await waiting
  expect(execute).not.toHaveBeenCalled()
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end').map(e => e.data))
    .toEqual([{ turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }])
})

it('prepare rejection closes the unowned turn and allows the next idle admission', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-prepare-rejected') })
  const execute = vi.fn(runExecute(agent))
  await expect(agent.externalTurns!.start!(async () => { throw Error('Admission refused') }, execute)).rejects.toThrow('Admission refused')
  expect(execute).not.toHaveBeenCalled()
  expect(agent.externalTurns!.pending()).toBeNull()
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end')).toHaveLength(1)
  await expect(agent.externalTurns!.start!(prepare(2), runExecute(agent))).resolves.toEqual({ reason: { kind: 'completed' } })
})

it('disposed cancellation keeps queued human input parked after prepare settles', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-disposed-queue') })
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const requests = vi.fn(); ctx.on('agent/request', async (_payload, next) => { requests(); return next() })
  const starting = agent.externalTurns!.start!(async ({ turn }) => {
    entered.resolve(undefined); await release.promise; return ownership(turn)
  }, runExecute(agent)).catch((error: unknown) => error)
  await entered.promise
  send(agent, 'Queued before disposal')
  agent.cancel({ kind: 'disposed' }, { keepInbox: true })
  release.resolve(undefined)
  expect(await starting).toEqual({ kind: 'disposed' })
  await agent.whenIdle()
  expect(agent.inbox.nextTurn).toHaveLength(1)
  expect(requests).not.toHaveBeenCalled()
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start')).toHaveLength(1)
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end').map(e => e.data))
    .toEqual([{ turn: 1, reason: { kind: 'aborted', reason: { kind: 'disposed' } } }])
})

for (const failure of ['turn/start', 'turn/owner', 'turn/end'] as const) it(`preserves recoverable state when ${failure} append fails`, async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId(`idle-append-${failure.replace('/', '-')}`) })
  const append = agent.session.append.bind(agent.session)
  const fault = vi.spyOn(agent.session, 'append').mockImplementation((...args) => {
    if (args[0] === failure) throw Error(`Failed ${failure}`)
    return Reflect.apply(append, agent.session, args) as ReturnType<typeof agent.session.append>
  })
  try { await expect(agent.externalTurns!.start!(prepare(1), runExecute(agent))).rejects.toThrow(`Failed ${failure}`) }
  finally { fault.mockRestore() }
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  expect(events.filter(e => e.type === 'turn/start')).toHaveLength(failure === 'turn/start' ? 0 : 1)
  expect(events.filter(e => e.type === 'turn/end')).toHaveLength(failure === 'turn/owner' ? 1 : 0)
  if (failure === 'turn/end') {
    expect(agent.externalTurns!.pending()).toEqual(ownership(1))
    await agent.externalTurns!.resume('fixture-engine/v1', async () => ({ reason: { kind: 'completed' } }))
    expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start')).toHaveLength(1)
  } else {
    expect(agent.externalTurns!.pending()).toBeNull()
    await agent.externalTurns!.start!(prepare(failure === 'turn/start' ? 1 : 2), runExecute(agent))
  }
})

it('parks queued input if an unowned failed turn cannot record its ending', async () => {
  const { ctx } = await harness()
  const { agent } = await ctx.agents.create({ sessionId: SessionId('idle-failed-closer') })
  const requests = vi.fn(); ctx.on('agent/request', async (_payload, next) => { requests(); return next() })
  const append = agent.session.append.bind(agent.session)
  const fault = vi.spyOn(agent.session, 'append').mockImplementation((...args) => {
    if (args[0] === 'turn/end') throw Error('Ending persistence failed')
    return Reflect.apply(append, agent.session, args) as ReturnType<typeof agent.session.append>
  })
  try {
    await expect(agent.externalTurns!.start!(async () => {
      send(agent, 'Queued while preparing')
      throw Error('Admission failed')
    }, runExecute(agent))).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: 'Admission failed' }), expect.objectContaining({ message: 'Ending persistence failed' })],
    })
    await agent.whenIdle()
    expect(requests).not.toHaveBeenCalled()
    expect(agent.inbox.nextTurn).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start')).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/end')).toHaveLength(0)
    await expect(agent.externalTurns!.start!(prepare(2), runExecute(agent))).rejects.toMatchObject({ code: 'agent_busy' })
  } finally { fault.mockRestore() }
})
