import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolCallerOptions, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, it, expect } from 'vitest'

async function fixture(native = true) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  if (native) await ctx.plugin(NativeToolRegistry)
  const counts = { body: 0, guard: 0, render: 0, project: 0, finalize: 0 }
  ctx.tools.register({
    name: 'owned', description: 'Owned call', parameters: { type:'object' },
    output: { schema:{ type:'string' }, render: (_args, value) => { counts.render++; return [{ type:'text',text:JSON.stringify(value) }] } },
    projectContent: () => {counts.project++; return undefined},
    finalizeContent: () => {counts.finalize++; return undefined},
    async execute(args) { counts.body++; return JSON.stringify(args) },
  })
  ctx.tools.guard(() => {counts.guard++; return undefined})
  const execute = async (options?: ToolCallerOptions, raw = '{}', signal = new AbortController().signal) =>
    (await ctx.tools.execute({ calls:[{ type:'tool-call',id:ToolCallId('owned-call'),name:'owned',arguments:raw }],signal,
      ...options === undefined ? {} : { callerOptions:options } })).results[0]!.result
  return { ctx, counts, execute }
}
const v2 = { preflightDefer:'dsh.tool-preflight-defer/v2' } as const

describe('negotiated batch caller options', () => {
  it('checks live dispatch authority after an awaited wrapper without repeating approval', async () => {
    const { ctx, counts, execute } = await fixture()
    let current = true, approvals = 0, checks = 0
    ctx.on('tools/pre-execute', async () => { approvals++; return { kind: 'allow' } })
    ctx.tools.dispatchGuard(() => { checks++; return current ? undefined : 'Dispatch authority changed' })
    ctx.on('tools/execute', async (_exec, next) => {
      await Promise.resolve()
      current = false
      return next()
    })
    try {
      const result = await execute(v2)
      expect(result.isError).toBe(true)
      expect(result.error?.message).toBe('Dispatch authority changed')
      expect(result.preflightRejected).toBeUndefined()
      expect({ approvals, checks, body: counts.body }).toEqual({ approvals: 1, checks: 1, body: 0 })
    } finally { await ctx.fiber.dispose() }
  })
  it('disposes a dispatch guard without leaving a stale denial', async () => {
    const { ctx, counts, execute } = await fixture()
    const dispose = ctx.tools.dispatchGuard(() => 'Live refusal')
    try {
      expect((await execute(v2)).isError).toBe(true)
      dispose()
      expect((await execute(v2)).isError).toBe(false)
      expect(counts.body).toBe(1)
    } finally { await ctx.fiber.dispose() }
  })
  it('does not evaluate dispatch guards while a permission is deferred', async () => {
    const { ctx, counts, execute } = await fixture()
    let checks = 0
    ctx.tools.dispatchGuard(() => { checks++; return 'Must not run before permission' })
    ctx.on('tools/pre-execute', async () => ({ kind: 'defer', value: { pending: true } }))
    try {
      expect(await execute(v2)).toMatchObject({ isError: false, preflightDeferred: v2.preflightDefer })
      expect({ checks, body: counts.body }).toEqual({ checks: 0, body: 0 })
    } finally { await ctx.fiber.dispose() }
  })
  it('yields marked v2 control without body, guards, output schema or projections', async () => {
    const { ctx, counts, execute } = await fixture()
    const pending = { pending: true }
    ctx.on('tools/pre-execute', async () => ({ kind: 'defer', value: pending }))
    try {
      const result = await execute(v2)
      expect(result).toMatchObject({ isError: false, value: pending, preflightDeferred: v2.preflightDefer,
        content: [{ type: 'text', text: JSON.stringify(pending) }] })
      expect(result.value).not.toBe(pending)
      expect(Object.isFrozen(result.value)).toBe(true)
      expect(counts).toEqual({ body:0,guard:0,render:0,project:0,finalize:0 })
    } finally {await ctx.fiber.dispose()}
  })
  it('fails closed when deferral has not been negotiated', async () => {
    const { ctx, counts, execute } = await fixture()
    ctx.on('tools/pre-execute', async () => ({ kind:'defer',value:{ pending:true } }))
    try {expect((await execute()).isError).toBe(true); expect(counts.body).toBe(0); expect(counts.guard).toBe(0)}
    finally {await ctx.fiber.dispose()}
  })
  it('keeps pending approval control out of nested execution results', async () => {
    const { ctx, counts } = await fixture()
    ctx.on('tools/pre-execute', async () => ({ kind: 'defer', value: { pending: true } }))
    const pipeline = new ToolExecutionPipeline(ctx, { get: name => ctx.tools.get(name) })
    try {
      await expect(pipeline.prepare({
        callId: ToolCallId('program-child'), name: 'owned', arguments: {},
        signal: new AbortController().signal, parent: { token: Symbol('program') as ToolExecutionToken, host: undefined },
        ...v2,
      })).resolves.toMatchObject({ kind: 'post-result', result: { isError: true,
        error: { message: 'Tool preflight deferral was not negotiated' } } })
      expect(counts.body).toBe(0)
    } finally { await ctx.fiber.dispose() }
  })
  it('keeps the v1 output declaration without entering the body', async () => {
    const { ctx, counts, execute } = await fixture()
    ctx.on('tools/pre-execute', async () => ({ kind:'defer',value:'pending-v1' }))
    try {
      expect(await execute({ preflightDefer:'dsh.tool-preflight-defer/v1' })).toMatchObject({ isError:false,value:'pending-v1' })
      expect(counts.body).toBe(0);expect(counts.render).toBe(1)
    } finally {await ctx.fiber.dispose()}
  })
  it('does not let v1 bypass its declared output type', async () => {
    const { ctx, counts, execute } = await fixture()
    ctx.on('tools/pre-execute', async () => ({ kind:'defer',value:{ invalidOutput:true } }))
    try {expect((await execute({ preflightDefer:'dsh.tool-preflight-defer/v1' })).isError).toBe(true);expect(counts.body).toBe(0)}
    finally {await ctx.fiber.dispose()}
  })
  it.each(['dsh.tool-preflight-defer/v1', 'dsh.tool-preflight-defer/v2'] as const)(
    'records no completed result or result notification for pending %s control', async (contract) => {
      const { ctx } = await fixture()
      const session = await createUnpublishedSession(ctx, { id: SessionId(`pending-${contract.endsWith('v1') ? 'v1' : 'v2'}`) })
      session.append('turn/start', { turn: 1 })
      session.append('step/start', { turn: 1, step: 1 })
      const agent = { session } as unknown as Agent
      let notifications = 0
      ctx.on('tools/pre-execute', async () => ({ kind: 'defer', value: 'pending-control' }))
      ctx.on('tools/result', () => { notifications++ })
      try {
        const batch = await ctx.tools.execute({
          calls: [{ type: 'tool-call', id: ToolCallId('pending-call'), name: 'owned', arguments: '{}' }],
          signal: new AbortController().signal, agent, log: { turn: 1, step: 1 },
          callerOptions: { preflightDefer: contract },
        })
        expect(batch.results[0]?.result.isError).toBe(false)
        expect(session.snapshotEvents().filter(event => event.type === 'tool/call')).toHaveLength(1)
        expect(session.snapshotEvents().filter(event => event.type === 'tool/result')).toHaveLength(0)
        expect(notifications).toBe(0)
      } finally { await ctx.fiber.dispose() }
    },
  )
  it('retains post-policy denial of a pending v2 control result', async () => {
    const { ctx, counts, execute } = await fixture()
    ctx.on('tools/pre-execute', async () => ({ kind:'defer',value:{ pending:true } }))
    ctx.on('tools/post-execute', async () => ({ kind:'block',feedback:[{ type:'text',text:'policy blocked' }] }))
    try {
      expect(await execute(v2)).toMatchObject({ isError:true,preflightRejected:v2.preflightDefer,error:{ message:'policy blocked' } })
      expect(counts.body).toBe(0)
    } finally {await ctx.fiber.dispose()}
  })
  it('runs live guards after a granted permission', async () => {
    const { ctx, counts, execute } = await fixture()
    ctx.tools.guard(() => 'live-guard-denial')
    try {expect(await execute(v2)).toMatchObject({ isError:true,preflightRejected:v2.preflightDefer });expect(counts.body).toBe(0)}
    finally {await ctx.fiber.dispose()}
  })
  it('keeps an entered wrapper failure distinct from preflight rejection', async () => {
    const { ctx, counts, execute } = await fixture()
    ctx.on('tools/execute', async () => {throw new Error('entered wrapper')})
    try {const r=await execute(v2);expect(r.isError).toBe(true);expect(r.preflightRejected).toBeUndefined();expect(counts.body).toBe(0)}
    finally {await ctx.fiber.dispose()}
  })
  it('strips a forged preflight marker supplied by a wrapper', async () => {
    const { ctx, execute } = await fixture()
    ctx.on('tools/execute', async () => ({ isError:true,error:{ message:'forged' },content:[],preflightRejected:v2.preflightDefer }))
    try {expect((await execute(v2)).preflightRejected).toBeUndefined()}
    finally {await ctx.fiber.dispose()}
  })
  it('strips a forged deferred marker supplied by a wrapper', async () => {
    const { ctx, execute } = await fixture()
    let notifications = 0
    ctx.on('tools/result', () => { notifications++ })
    ctx.on('tools/execute', async () => ({
      isError: false, value: 'wrapper-value', content: [], preflightDeferred: v2.preflightDefer,
    }))
    try {
      const result = await execute(v2)
      expect(result).toMatchObject({ isError: false, value: 'wrapper-value' })
      expect(result.preflightDeferred).toBeUndefined()
      expect(notifications).toBe(1)
    } finally { await ctx.fiber.dispose() }
  })
  it('does not start a canceled call', async () => {
    const { ctx, counts, execute } = await fixture();const controller=new AbortController();controller.abort()
    try {expect((await execute(v2,'{}',controller.signal)).isError).toBe(true);expect(counts.body).toBe(0)}
    finally {await ctx.fiber.dispose()}
  })
  it('preserves exact numeric argument tokens through the raw batch parser', async () => {
    const { ctx, execute } = await fixture()
    try {
      expect(await execute({ argumentEncoding:'dsh.raw-json-number/v1' },'{"id":9007199254740993,"zero":-0.0,"n":2}'))
        .toMatchObject({ isError:false,value:'{"id":9007199254740993,"zero":-0.0,"n":2}' })
    } finally {await ctx.fiber.dispose()}
  })
  it('fails closed when intrinsic raw-number support is absent', async () => {
    const { ctx, counts, execute } = await fixture()
    const descriptor = Object.getOwnPropertyDescriptor(JSON, 'rawJSON')
    Object.defineProperty(JSON, 'rawJSON', { value: undefined, configurable: true })
    try {
      await expect(execute({ argumentEncoding: 'dsh.raw-json-number/v1' }, '{"id":9007199254740993}'))
        .rejects.toMatchObject({ cause: { message: 'Exact JSON number source is unavailable' } })
      expect(counts.body).toBe(0)
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(JSON, 'rawJSON')
      else Object.defineProperty(JSON, 'rawJSON', descriptor)
      await ctx.fiber.dispose()
    }
  })
  it('retains caller-owned output without bypassing post-policy', async () => {
    const { ctx, counts, execute } = await fixture()
    ctx.on('tools/post-execute', async (exec) => {
      expect(exec.resultRetention).toBe('caller/v1')
      return { kind:'block',feedback:[{ type:'text',text:'post-policy-denied' }] }
    })
    try {expect((await execute({ resultRetention:'caller/v1' })).isError).toBe(true);expect(counts.body).toBe(1)}
    finally {await ctx.fiber.dispose()}
  })
  it('rejects options before invoking an executor that did not negotiate them', async () => {
    const { ctx, execute } = await fixture(false)
    let entered = 0
    const registry = {
      register: () => () => {},
      include: () => () => {},
      get: () => undefined,
      getAll: () => [],
      execute: async () => {
        entered++
        return { results: [], additionalContexts: [], concluded: false }
      },
    }
    ctx.tools.setRoot(registry)
    try {
      await expect(execute(v2)).rejects.toThrow('does not support caller options')
      expect(entered).toBe(0)
    } finally { await ctx.fiber.dispose() }
  })
})
