/**
 * The treasury section's commands: hold the withdraw sheet, withdraw from the game's treasury, and close an idle pot:
 * settle the lost flip only the next bet would settle, then move the pot into the treasury once its time is up.
 */
import { memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import type { Session } from "@obsidion/front-core"
import { failureCodeOf, runOperation } from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { doublerAmount } from "../doubler"
import { sendOptions } from "../doublerReads"
import copy from "./TreasurySection.copy"

export interface TreasuryState {
  sheet: boolean
  withdrawing: boolean
  error?: ErrorCode
  /** A settle or a move of the pot into the treasury is running. */
  closing?: boolean
  closeError?: ErrorCode
}

export interface TreasuryFlow {
  state: ReadonlyStore<TreasuryState>
  start(signal: AbortSignal): void
  openSheet(): void
  closeSheet(): void
  withdraw(amount: bigint): Promise<void>
  settle(): Promise<void>
  expire(): Promise<void>
}

export function openTreasuryFlow(
  session: Pick<Session, "operations" | "page" | "doubler">,
  /** The full link's fragment. */
  fragment: string,
): TreasuryFlow {
  const isFlowCancelled = flowCancelled(session.page.platform)
  const state = memoryStore<TreasuryState>({ sheet: false, withdrawing: false })
  const close = async (flow: "doubler-settle" | "doubler-expire", summary: string) => {
    if (state.get().closing) return
    state.set({ ...state.get(), closing: true, closeError: undefined })
    try {
      await runOperation(
        session,
        isFlowCancelled,
        { operationId: crypto.randomUUID(), flow, summary },
        async (op) => {
          const client = await session.doubler.client(fragment)
          if (flow === "doubler-expire") return client.expire(sendOptions(op))
          await client.settle(sendOptions(op))
          return undefined
        },
        (txHash) => txHash,
      )
      state.set({ ...state.get(), closing: false })
    } catch (e) {
      state.set({
        ...state.get(),
        closing: false,
        closeError: isFlowCancelled(e) ? undefined : failureCodeOf(e),
      })
    }
    session.doubler.snapshot(fragment).refresh()
  }
  return {
    state: state.readonly,
    start() {},
    openSheet: () => state.set({ sheet: true, withdrawing: false }),
    closeSheet() {
      if (!state.get().withdrawing) state.set({ sheet: false, withdrawing: false })
    },
    settle: () => close("doubler-settle", copy.settleSummary),
    expire: () => close("doubler-expire", copy.expireSummary),
    async withdraw(amount) {
      if (state.get().withdrawing) return
      state.set({ sheet: true, withdrawing: true })
      try {
        await runOperation(
          session,
          isFlowCancelled,
          {
            operationId: crypto.randomUUID(),
            flow: "doubler-withdraw",
            summary: fmt(copy.summary, { amount: doublerAmount(amount) }),
          },
          async (op) =>
            (await session.doubler.client(fragment)).withdrawTreasury(amount, sendOptions(op)),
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
      session.doubler.snapshot(fragment).refresh()
    },
  }
}
