/** The new game's commands: hold the terms on the confirm sheet, open the game, and keep its link. */
import { memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import type { LongShotGameParams } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../operations/operations"
import { shortLongShotUrl } from "../../shortLinks"
import { longShotAmount } from "../longShot"
import copy from "./NewLongShotScreen.copy"

export interface NewLongShotState {
  /** The terms the confirm sheet shows. */
  confirming?: LongShotGameParams
  opening: boolean
  error?: ErrorCode
  /** The opened game's link to share. */
  opened?: string
}

export interface NewLongShotFlow {
  state: ReadonlyStore<NewLongShotState>
  start(signal: AbortSignal): void
  confirm(game: LongShotGameParams): void
  back(): void
  open(): Promise<void>
}

export function openNewLongShotFlow(
  session: Pick<Session, "operations" | "page" | "longShot">,
): NewLongShotFlow {
  const state = memoryStore<NewLongShotState>({ opening: false })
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
          {
            operationId: crypto.randomUUID(),
            flow: "longshot-open",
            summary: fmt(copy.openSummary, { amount: longShotAmount(confirming.treasury) }),
          },
          (op) => session.longShot.open(confirming, op),
          (r) => r.txHash,
        )
        state.set({ opening: false, opened: shortLongShotUrl(opened.shortFragment) })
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
