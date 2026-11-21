/** The new game's commands: hold the terms on the confirm sheet, open the game, and keep its link. */
import { memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import type { HotPotatoParams } from "@obsidion/sdk"
import { fmt } from "../../../../lib/fmt"
import type { Session } from "../../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../../operations/operations"
import { doublerAmount } from "../../doubler"
import { shortDoublerUrl } from "../../../shortLinks"
import copy from "./NewHotPotatoScreen.copy"

export interface NewHotPotatoState {
  /** The terms the confirm sheet shows. */
  confirming?: HotPotatoParams
  opening: boolean
  error?: ErrorCode
  /** The caught error behind `error`, so passkey policy refusals keep their own copy. */
  failure?: unknown
  /** The opened game's link to share. */
  opened?: string
}

export interface NewHotPotatoFlow {
  state: ReadonlyStore<NewHotPotatoState>
  start(signal: AbortSignal): void
  confirm(params: HotPotatoParams): void
  back(): void
  open(): Promise<void>
}

export function openNewHotPotatoFlow(
  session: Pick<Session, "operations" | "page" | "hotPotato">,
): NewHotPotatoFlow {
  const state = memoryStore<NewHotPotatoState>({ opening: false })
  return {
    state: state.readonly,
    start() {},
    confirm: (params) => state.set({ confirming: params, opening: false }),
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
            flow: "hot-potato-open",
            summary: fmt(copy.openSummary, { amount: doublerAmount(confirming.seed) }),
          },
          (op) => session.hotPotato.open(confirming, op),
          (r) => r.txHash,
        )
        state.set({ opening: false, opened: shortDoublerUrl(opened.shortFragment) })
      } catch (e) {
        if (!isFlowCancelled(e)) console.warn("[hot-potato] open failed", e)
        state.set({
          confirming,
          opening: false,
          error: isFlowCancelled(e) ? undefined : failureCodeOf(e),
          failure: isFlowCancelled(e) ? undefined : e,
        })
      }
    },
  }
}
