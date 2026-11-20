/** The new envelope's commands: hold the terms on the confirm sheet, open the envelope, and keep its link. */
import { memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import { assertEnvelopeTerms, type RedEnvelopeParams } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../operations/operations"
import { shortDoublerUrl } from "../../shortLinks"
import { envelopeAmount } from "../redEnvelope"
import copy from "./NewEnvelopeScreen.copy"

export interface NewEnvelopeState {
  /** The terms the confirm sheet shows. */
  confirming?: RedEnvelopeParams
  opening: boolean
  error?: ErrorCode
  /** The opened envelope's short link to share. */
  opened?: string
}

export interface NewEnvelopeFlow {
  state: ReadonlyStore<NewEnvelopeState>
  start(signal: AbortSignal): void
  confirm(terms: RedEnvelopeParams): void
  back(): void
  open(): Promise<void>
}

export function openNewEnvelopeFlow(
  session: Pick<Session, "operations" | "page" | "redEnvelope">,
): NewEnvelopeFlow {
  const state = memoryStore<NewEnvelopeState>({ opening: false })
  return {
    state: state.readonly,
    start() {},
    confirm: (terms) => state.set({ confirming: terms, opening: false }),
    back() {
      if (!state.get().opening) state.set({ opening: false })
    },
    async open() {
      const { confirming, opening } = state.get()
      if (!confirming || opening) return
      state.set({ confirming, opening: true })
      try {
        assertEnvelopeTerms(confirming)
        const opened = await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "red-envelope-open",
            summary: fmt(copy.openSummary, { amount: envelopeAmount(confirming.total) }),
          },
          (op) => session.redEnvelope.open(confirming, op),
          (r) => r.txHash,
        )
        state.set({ opening: false, opened: shortDoublerUrl(opened.shortFragment) })
      } catch (e) {
        state.set({
          confirming,
          opening: false,
          error: isFlowCancelled(e) ? undefined : failureCodeOf(e),
        })
      }
    },
  }
}
