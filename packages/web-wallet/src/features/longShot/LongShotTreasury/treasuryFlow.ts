/** The treasury section's commands: hold the withdraw sheet, and withdraw from the game's treasury. */
import { memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../operations/operations"
import { longShotAmount } from "../longShot"
import { sendOptions } from "../longShotReads"
import copy from "./LongShotTreasury.copy"

export interface TreasuryState {
  sheet: boolean
  withdrawing: boolean
  error?: ErrorCode
}

export interface TreasuryFlow {
  state: ReadonlyStore<TreasuryState>
  start(signal: AbortSignal): void
  openSheet(): void
  closeSheet(): void
  withdraw(amount: bigint): Promise<void>
}

export function openTreasuryFlow(
  session: Pick<Session, "operations" | "page" | "longShot">,
  /** The full link's fragment. */
  fragment: string,
): TreasuryFlow {
  const state = memoryStore<TreasuryState>({ sheet: false, withdrawing: false })
  return {
    state: state.readonly,
    start() {},
    openSheet: () => state.set({ sheet: true, withdrawing: false }),
    closeSheet() {
      if (!state.get().withdrawing) state.set({ sheet: false, withdrawing: false })
    },
    async withdraw(amount) {
      if (state.get().withdrawing) return
      state.set({ sheet: true, withdrawing: true })
      try {
        await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "longshot-withdraw",
            summary: fmt(copy.summary, { amount: longShotAmount(amount) }),
          },
          async (op) =>
            (await session.longShot.client(fragment)).withdrawTreasury(amount, sendOptions(op)),
          (txHash) => txHash,
        )
        state.set({ sheet: false, withdrawing: false })
      } catch (e) {
        state.set({
          sheet: true,
          withdrawing: false,
          error: isFlowCancelled(e) ? undefined : failureCodeOf(e),
        })
      }
      session.longShot.snapshot(fragment).refresh()
    },
  }
}
