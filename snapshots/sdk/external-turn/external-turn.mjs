import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { canonicalHeader } from '@deepseek-ai/dsh-session-store'

export const name = 'snapshot-external-turn'
export const inject = ['agents']

/** Commit one deterministic external turn without entering the default model loop. */
export function apply(ctx) {
  ctx.on('agent/request', async () => {
    throw new Error('external-turn snapshot entered default model preparation')
  })
  ctx.on('agent/execute-turn', async ({ agent, input, turn, signal }) => {
    signal.throwIfAborted()
    agent.session.append('step/start', { turn, step: 1 })
    for (const { message, intent } of input.assembly.systemUpdates(false)) {
      agent.session.append('system/message', { turn, step: 1, message }, intent)
    }
    for (const message of input.messages) agent.session.append('user/message', message, { surfaceOp: 'append' })
    agent.session.append('request/header', {
      header: canonicalHeader({ config: { ...input.selection }, tools: input.assembly.tools }),
      reason: 'initial',
    })
    agent.session.append('request/context', {
      provider: input.selection.provider,
      model: input.selection.model,
    })
    agent.session.append('assistant/message', {
      turn,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'External SDK turn completed.' }],
        source: { kind: 'model', provider: input.selection.provider, model: input.selection.model },
      }),
      usage: { inputTokens: 3, outputTokens: 4 },
      stream: [
        { type: 'chunk', time: 0, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
        { type: 'text-chunks', time0: 0, index: 0, dt: [0], texts: ['External SDK turn completed.'] },
        { type: 'chunk', time: 0, chunk: { type: 'block-end', index: 0, block: { type: 'text', text: 'External SDK turn completed.' } } },
        { type: 'chunk', time: 0, chunk: { type: 'usage', usage: { inputTokens: 3, outputTokens: 4 } } },
        { type: 'chunk', time: 0, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    }, { surfaceOp: 'append' })
    agent.session.append('step/end', { turn, step: 1 })
    return { reason: { kind: 'completed' } }
  })
}
