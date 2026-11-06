import {
  derived,
  heldPoll,
  holding,
  memoryStore,
  within,
  type BurnDurations,
  type ReadonlyStore,
  type WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import type { Session } from "../../session/session"
import {
  fasterWithdrawalOffer,
  loadFasterWithdrawal,
  type FasterWithdrawalState,
  type LoadFasterWithdrawal,
} from "./useFasterWithdrawal"
import { SWAP_QUOTE_REFRESH_MS } from "./withdrawQuote"

export interface FasterQuery {
  node: WithdrawalSpeedupNode
  load?: LoadFasterWithdrawal
}

/**
 * The faster option for a node's burn, re-quoted every {@link SWAP_QUOTE_REFRESH_MS} while a view
 * offers it: waiting moves the burn later in its epoch.
 */
export function fasterOffers(
  burnDurations: BurnDurations,
  page: Pick<Session["page"], "config" | "chain" | "speedupEstimators">,
) {
  const poll = heldPoll("fasterOffer", {
    key: ({ node }: FasterQuery) => node,
    every: SWAP_QUOTE_REFRESH_MS,
    // A quote slower than two refreshes would price a burn that now lands later.
    read: async ({ node, load }, { signal }) =>
      fasterWithdrawalOffer(
        await within(
          load ? load(node) : loadFasterWithdrawal(node, burnDurations, page),
          "fasterOffer",
          { ms: 2 * SWAP_QUOTE_REFRESH_MS, signal },
        ),
      ),
  })
  return {
    task: poll.task,
    /** No offer when a quote fails. `answerWithinMs` ends the loading; a later answer lands. */
    read(query: FasterQuery, answerWithinMs?: number): ReadonlyStore<FasterWithdrawalState> {
      const late = memoryStore(false)
      const state = derived([poll.read(query), late], (answer, gaveUp) => ({
        offer: answer?.failed ? undefined : answer?.value,
        loading: !answer && !gaveUp,
      }))
      return holding(state, () => {
        if (answerWithinMs === undefined) return () => {}
        const timer = setTimeout(() => late.set(true), answerWithinMs)
        return () => {
          clearTimeout(timer)
          late.set(false)
        }
      })
    },
  }
}
