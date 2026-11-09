/** Loader process fixture: publish a real Agent, drive and flush its delegated turn. */
import { boot } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import { SessionId } from '@deepseek-ai/dsh-session'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('Expected a cordis.yml path')
const ctx = await boot('external-turn-fixture', configPath)
try {
  const { agent } = await ctx.agents.create({ sessionId: SessionId('external-loader'),
    agentOptions: { provider: 'external-fixture', model: 'fixture/v1' } })
  const result = await runFixtureTurn(ctx, { task: 'Use the external engine.' })
  process.stdout.write(`${JSON.stringify({ result, events: agent.session.snapshotEvents().map(event => ({ type: event.type, data: event.data })) })}\n`)
} finally {
  await ctx.fiber.dispose()
}
