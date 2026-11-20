/** The new flip request's commands: hold its amount on the confirm sheet, open its flip, and keep its link. */
import { memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../operations/operations"
import { doublerAmount } from "../../doubler/doubler"
import parent from "../flipRequest.copy"
import type { NewFlipRequest } from "../flipRequestReads"

export interface NewFlipRequestState {
  /** The request the confirm sheet shows, and its amount in base units. */
  confirming?: NewFlipRequest & { amount: bigint }
  opening: boolean
  error?: ErrorCode
  /** The opened request's link to share. */
  opened?: string
}

export interface NewFlipRequestFlow {
  state: ReadonlyStore<NewFlipRequestState>
  start(signal: AbortSignal): void
  confirm(request: NewFlipRequest & { amount: bigint }): void
  back(): void
  open(): Promise<void>
}

export function openNewFlipRequestFlow(
  session: Pick<Session, "operations" | "page" | "flipRequest">,
): NewFlipRequestFlow {
  const state = memoryStore<NewFlipRequestState>({ opening: false })
  return {
    state: state.readonly,
    start() {},
    confirm(request) {
      state.set({ confirming: request, opening: false })
      session.flipRequest.prepare()
    },
    back() {
      if (!state.get().opening) state.set({ opening: false })
    },
    async open() {
      const { confirming, opening } = state.get()
      if (!confirming || opening) return
      state.set({ confirming, opening: true })
      try {
        const opened = await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "flip-request-open",
            summary: fmt(parent.openSummary, { amount: doublerAmount(confirming.amount) }),
          },
          (op) => session.flipRequest.open(confirming, op),
          (r) => r.txHash,
        )
        state.set({ confirming, opening: false, opened: opened.url })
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
