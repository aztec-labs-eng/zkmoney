/**
 * A flip request's commands: flip for it, and follow the flip to the side its round lands on. The escrow proves and
 * sends after the passkey approves it, under its own operation, while the coin rests. The side is read off the drand
 * round the moment it is published, before any settle.
 */
import { bestEffort, memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../operations/operations"
import { doublerAmount } from "../../doubler/doubler"
import { sendOptions } from "../../doubler/doublerReads"
import parent from "../flipRequest.copy"

export interface FlipRequestFlowState {
  /** The flip's confirm sheet is open. */
  sheet: boolean
  /** The flip runs, from the tap until it is sent or fails. */
  paying: boolean
  /** The escrow proves: the coin rests, so the spin never competes with the proof. */
  proving: boolean
  /** The coin is in the air on this screen: from this payer's passkey, or a pending flip seen here. */
  airborne: boolean
  /** Whether the flip landed heads, read off its round before any settle. */
  heads?: boolean
  /** The coin finished landing: the result shows. */
  landed: boolean
  error?: ErrorCode
}

export const INITIAL_FLIP_REQUEST: FlipRequestFlowState = {
  sheet: false,
  paying: false,
  proving: false,
  airborne: false,
  landed: false,
}

export interface FlipRequestFlow {
  state: ReadonlyStore<FlipRequestFlowState>
  start(signal: AbortSignal): void
  openSheet(): void
  closeSheet(): void
  flip(): Promise<void>
  landed(): void
}

export function openFlipRequestFlow(
  session: Pick<Session, "operations" | "page" | "flipRequest" | "doubler">,
  fragment: string,
  /** What the request asks for, in base units: a flip escrows twice it. */
  amount: bigint,
): FlipRequestFlow {
  const { page, flipRequest, doubler } = session
  const entry = flipRequest.snapshot(fragment)
  const state = memoryStore<FlipRequestFlowState>(INITIAL_FLIP_REQUEST)
  const patch = (next: Partial<FlipRequestFlowState>) => state.set({ ...state.get(), ...next })
  const read = () => {
    const s = entry.get()
    return s.status === "ready" ? s.value : undefined
  }
  /** The reveal this screen holds: one round. */
  let revealing: { round: bigint; off: () => void } | undefined
  const stopRevealing = () => {
    revealing?.off()
    revealing = undefined
  }

  /** On each read and each second: put a pending flip in the air, and land it once its round is out. */
  const check = () => {
    const snapshot = read()
    if (!snapshot) return
    if (snapshot.status === "heads" || snapshot.status === "tails") {
      stopRevealing()
      if (state.get().heads === undefined) patch({ heads: snapshot.status === "heads" })
      return
    }
    if (snapshot.status !== "pending") return
    if (!state.get().airborne) patch({ airborne: true })
    const { landsAt, targetRound } = snapshot
    if (landsAt === undefined || targetRound === undefined || page.now() < landsAt) return
    if (revealing?.round === targetRound) return
    stopRevealing()
    const reveal = doubler.reveal(String(targetRound))
    const shown = () => {
      const r = reveal.get()
      if (r.status === "ready" && state.get().heads === undefined) patch({ heads: r.value })
    }
    revealing = { round: targetRound, off: reveal.subscribe(shown) }
    shown()
  }

  return {
    state: state.readonly,
    start(signal) {
      const offs = [entry.subscribe(check), page.seconds.subscribe(check)]
      signal.addEventListener("abort", () => {
        offs.forEach((off) => off())
        stopRevealing()
      })
      check()
    },
    openSheet() {
      patch({ sheet: true, error: undefined })
      flipRequest.prepare()
      // The bet account and its approvals, ready before the passkey prompt needs the click's window.
      void bestEffort(
        "unknown",
        flipRequest.client(fragment).then((client) => client.prepare()),
      )
    },
    closeSheet() {
      if (!state.get().paying) patch({ sheet: false, error: undefined })
    },
    landed: () => patch({ landed: true }),
    async flip() {
      if (state.get().paying || read()?.status !== "open") return
      patch({ paying: true, error: undefined })
      try {
        await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "flip-request-flip",
            summary: fmt(parent.flipSummary, { amount: doublerAmount(amount * 2n) }),
          },
          async (op) => {
            const client = await flipRequest.client(fragment)
            const options = sendOptions(op)
            return client.flip({
              ...options,
              // The coin shows once the passkey approves; it rests while the escrow proves behind it.
              onAuthorized: () => patch({ sheet: false, proving: true, airborne: true }),
              onTxHash: async (txHash, sent) => {
                await options.onTxHash?.(txHash, sent)
                patch({ proving: false })
              },
            })
          },
          (r) => r.txHash,
        )
        patch({ paying: false })
        entry.refresh()
      } catch (e) {
        entry.refresh()
        if (isFlowCancelled(e)) return patch({ paying: false })
        patch({
          paying: false,
          proving: false,
          airborne: false,
          sheet: true,
          error: failureCodeOf(e),
        })
      }
    },
  }
}
