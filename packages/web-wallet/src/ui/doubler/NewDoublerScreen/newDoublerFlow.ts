/** The new game's commands: hold the terms on the confirm sheet, open the game, and keep its link. */
import { memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import type { DoublerGameParams } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import type { Session } from "@obsidion/front-core"
import { failureCodeOf, runOperation } from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { doublerAmount } from "../doubler"
import { shortDoublerUrl } from "../doublerShare"
import copy from "./NewDoublerScreen.copy"

export interface NewDoublerState {
  /** The terms the confirm sheet shows. */
  confirming?: DoublerGameParams
  opening: boolean
  error?: ErrorCode
  /** The opened game's link to share. */
  opened?: string
}

export interface NewDoublerFlow {
  state: ReadonlyStore<NewDoublerState>
  start(signal: AbortSignal): void
  confirm(game: DoublerGameParams): void
  back(): void
  open(): Promise<void>
}

export function openNewDoublerFlow(
  session: Pick<Session, "operations" | "page" | "doubler">,
): NewDoublerFlow {
  const isFlowCancelled = flowCancelled(session.page.platform)
  const state = memoryStore<NewDoublerState>({ opening: false })
  return {
    state: state.readonly,
    start() {},
    confirm: (game) => state.set({ confirming: game, opening: false }),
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
          isFlowCancelled,
          {
            operationId: crypto.randomUUID(),
            flow: "doubler-open",
            summary: fmt(copy.openSummary, { amount: doublerAmount(confirming.treasury) }),
          },
          (op) => session.doubler.open(confirming, op),
          (r) => r.txHash,
        )
        state.set({
          opening: false,
          opened: shortDoublerUrl(opened.shortFragment),
        })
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
