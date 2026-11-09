/** Shared pure fold of the Session's turn and step events. */
import type { TurnBoundaryProjection } from './types.ts'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { ExternalTurnOwnershipError, parseExternalTurnOwnership } from '@deepseek-ai/dsh-session'
import { brandNumber } from '@deepseek-ai/dsh-brand'
import { z as zod } from 'zod'

const sessionSeqSchema = zod.number().int().nonnegative().transform(brandNumber<SessionSeq>)

const turnBoundaryProjectionSchema: zod.ZodType<TurnBoundaryProjection> = zod.object({
  openTurnStartSeq: sessionSeqSchema.nullable(),
  lastStepStartSeq: sessionSeqSchema.nullable(),
  lastStepBoundary: zod.object({
    kind: zod.union([zod.literal('start'), zod.literal('end')]),
    seq: sessionSeqSchema,
  }).nullable(),
  lastTurn: zod.number().int().nonnegative(),
  externalOwner: zod.object({ contract: zod.literal('dsh.external-turn/v1'), turn: zod.number().int().positive(),
    engine: zod.string().min(1), binding: zod.string().min(1), seq: sessionSeqSchema }).nullable(),
})

/** Host projection of agent turn and step boundaries. */
export const turnBoundaryProjectionDefinition = {
  key: 'turnBoundary',
  stateVersion: 3,
  stateSchema: turnBoundaryProjectionSchema,
  init: () => ({
    openTurnStartSeq: null,
    lastStepStartSeq: null,
    lastStepBoundary: null,
    lastTurn: 0,
    externalOwner: null,
  }),
  apply: (state, event) => {
    switch (event.type) {
      case 'turn/start':
        if (state.externalOwner) throw new ExternalTurnOwnershipError('owner_mismatch')
        return {
          ...state,
          openTurnStartSeq: event.seq,
          lastTurn: event.data.turn,
          externalOwner: null,
        }
      case 'turn/end':
        return event.data.turn === state.lastTurn ? {
          ...state,
          openTurnStartSeq: null,
          externalOwner: null,
        } : state
      case 'turn/owner': {
        const owner = parseExternalTurnOwnership(event.data, state.openTurnStartSeq === null ? 0 : state.lastTurn)
        if (state.externalOwner && (state.externalOwner.engine !== owner.engine || state.externalOwner.binding !== owner.binding))
          throw new ExternalTurnOwnershipError('owner_mismatch')
        if (state.openTurnStartSeq !== null && state.lastStepStartSeq !== null
          && state.lastStepStartSeq > state.openTurnStartSeq) {
          throw new ExternalTurnOwnershipError('turn_already_started')
        }
        return state.externalOwner ? state : { ...state, externalOwner: { ...owner, seq: event.seq } }
      }
      case 'step/start':
        return {
          ...state,
          lastStepStartSeq: event.seq,
          lastStepBoundary: { kind: 'start', seq: event.seq },
        }
      case 'step/end':
        return {
          ...state,
          lastStepBoundary: { kind: 'end', seq: event.seq },
        }
      default:
        return state
    }
  },
} satisfies ProjectionDefinition<'turnBoundary', TurnBoundaryProjection>
