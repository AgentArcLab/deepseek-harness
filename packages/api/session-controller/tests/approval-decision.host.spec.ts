import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import ApprovalService, { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import SessionController from '../src/index.ts'
import { createSessionTestController, createSessionTestRemote, type TestSessionRemote } from './test-remote.ts'

const defaults = {
  defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
  cwd: '/tmp',
}

async function fixture(withApproval = true): Promise<{
  ctx: Context
  controller: SessionController
  agent: Agent
  sessionId: SessionId
  remote: TestSessionRemote
}> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  if (withApproval) await ctx.plugin(ApprovalService)
  const sessionId = SessionId(`approval-rpc-${Math.random().toString(16).slice(2)}`)
  const { agent } = await ctx.agents.create({ sessionId, meta: { cwd: defaults.cwd } })
  agent.session.append('turn/start', { turn: 1 })
  const controller = await createSessionTestController(ctx, defaults)
  const remote = await createSessionTestRemote(ctx, defaults)
  return { ctx, controller, agent, sessionId, remote }
}

describe('SessionController.approvalDecision', () => {
  it('routes the public Session RPC to the live approval service and completes the request', async () => {
    const { ctx, remote, agent, sessionId } = await fixture()
    let received: ApprovalRequest | undefined
    let answer!: (outcome: ApprovalOutcome) => void
    ctx.on('approval/request', (request) => {
      received = request
      return new Promise<ApprovalOutcome>((resolve) => { answer = resolve })
    })

    const waiting = ctx.approval.request({ agent, toolName: 'write_workspace_file' })
    await vi.waitFor(() => { expect(received?.requestId).toBeDefined() })
    const requestId = received?.requestId
    expect(requestId).toBeDefined()
    if (requestId === undefined) throw new Error('approval request id was not published')
    const result = await remote.approvalDecision({
      sessionId,
      requestId,
      decision: 'allowed-once',
    })

    expect(result).toEqual({ ok: true, value: { accepted: true, outcome: 'allowed-once' } })
    await expect(waiting).resolves.toBe('allowed-once')
    await expect(remote.approvalDecision({ sessionId, requestId, decision: 'rejected' }))
      .resolves.toEqual({ ok: true, value: { accepted: false, reason: 'request-stale' } })
    answer('rejected')
  })

  it('returns stale for a foreign Session or an unknown approval request', async () => {
    const { ctx, remote, agent, sessionId } = await fixture()
    let received: ApprovalRequest | undefined
    let answer!: (outcome: ApprovalOutcome) => void
    ctx.on('approval/request', (request) => {
      received = request
      return new Promise<ApprovalOutcome>((resolve) => { answer = resolve })
    })
    const waiting = ctx.approval.request({ agent, toolName: 'write_workspace_file' })
    await vi.waitFor(() => { expect(received?.requestId).toBeDefined() })
    const requestId = received!.requestId!
    const foreignId = SessionId('approval-rpc-foreign')
    const { agent: foreign } = await ctx.agents.create({ sessionId: foreignId, meta: { cwd: defaults.cwd } })
    foreign.session.append('turn/start', { turn: 1 })

    await expect(remote.approvalDecision({ sessionId: foreignId, requestId, decision: 'rejected' }))
      .resolves.toEqual({ ok: true, value: { accepted: false, reason: 'request-stale' } })
    await expect(remote.approvalDecision({ sessionId, requestId: ApprovalRequestId('missing'), decision: 'rejected' }))
      .resolves.toEqual({ ok: true, value: { accepted: false, reason: 'request-stale' } })
    answer('rejected')
    await expect(waiting).resolves.toBe('rejected')
  })

  it('returns a typed unavailable error when the Host does not compose approval', async () => {
    const { controller, sessionId } = await fixture(false)
    await expect(controller.approvalDecision({
      sessionId,
      requestId: ApprovalRequestId('missing'),
      decision: 'rejected',
    })).rejects.toMatchObject({
      code: 'session/approval-unavailable',
    })
  })
})
