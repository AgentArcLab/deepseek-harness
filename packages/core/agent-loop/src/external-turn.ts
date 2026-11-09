/** External whole-turn execution contracts owned by the Agent Loop. */
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { ExternalTurnOwnership, TurnEndReason, UserMessage } from '@deepseek-ai/dsh-session'
import type { Scoped } from '@deepseek-ai/dsh-scope'
import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import type { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'

/** Input admitted through the Host inbox, prompt assembly and pre-step policy. */
export type TurnInput =
  | { kind: 'reject' }
  | {
    kind: 'enter'
    messages: UserMessage[]
    assembly: PromptAssembly
    selection: Readonly<ModelSelection>
    toolStep: ToolStep
    startsRequestSeries?: true
  }

/** A delegated engine's completed turn; undefined delegates to the standard loop. */
export type TurnExecutionResult = { reason: TurnEndReason } | undefined

/** Host-controlled start and recovery of a whole-turn executor. */
export interface ExternalTurnHost {
  readonly contract: 'dsh.external-turn-host/v1'
  readonly idleAdmissionContract?: 'dsh.external-turn-start/v1'
  /** Claim the currently running turn before any step or external effect. */
  claim(ownership: ExternalTurnOwnership): import('@deepseek-ai/dsh-session').SessionSeq
  /** Return detached ownership of the unclosed turn, or null. */
  pending(): ExternalTurnOwnership | null
  /** Resume one persisted external turn without starting a new turn or default request. */
  resume(engine: string, execute: (payload: {
    ownership: ExternalTurnOwnership
    turn: number
    signal: AbortSignal
    prepareInput: (step: number) => Promise<TurnInput>
  }) => Promise<{ reason: TurnEndReason }>): Promise<{ reason: TurnEndReason }>
  /** Start and own one whole turn from the true idle phase. */
  start?(prepare: (payload: { turn: number; signal: AbortSignal }) => Promise<ExternalTurnOwnership>, execute: (payload: {
    ownership: ExternalTurnOwnership
    turn: number
    signal: AbortSignal
    prepareInput: (step: number) => Promise<TurnInput>
  }) => Promise<{ reason: TurnEndReason }>): Promise<{ reason: TurnEndReason }>
}

declare module '@deepseek-ai/dsh-agent/types' {
  interface Agent {
    /** Optional explicit whole-turn ownership and cold recovery capability. */
    readonly externalTurns?: ExternalTurnHost
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Execute the whole admitted turn instead of the standard model/tool loop.
     * Calling next() preserves the default loop exactly. A handled external turn
     * skips ordinary model preparation, step dispatch and turn-stopping listeners.
     * @param payload.agent - Agent whose lifecycle contains the execution.
     * @param payload.input - initial admitted input and assembled prompt/tools.
     * @param payload.turn - open Host turn number.
     * @param payload.signal - cancellation signal; an engine must quiesce before returning.
     * @param payload.prepareInput - claim next-step input through assembly and pre-step policy.
     * @mode waterfall
     */
    'agent/execute-turn'(
      this: Scoped<import('@deepseek-ai/dsh-agent').Agent>,
      payload: {
        agent: import('@deepseek-ai/dsh-agent').Agent
        input: Extract<TurnInput, { kind: 'enter' }>
        turn: number
        signal: AbortSignal
        prepareInput: (step: number) => Promise<TurnInput>
      },
      next: () => Promise<TurnExecutionResult>,
    ): Promise<TurnExecutionResult>
  }
}
