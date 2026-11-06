import { heldPoll, within } from "@obsidion/front-core"
import type { PageFacts } from "../../session/pageChain"
import {
  SWAP_QUOTE_REFRESH_MS,
  type SimulateSwap,
  type SwapArgs,
  type SwapQuote,
} from "./withdrawQuote"

/** A simulation, with the scope and route its fee belongs to. */
export interface SwapQuoteAnswer {
  scope: string
  route: string
  quote: SwapQuote
}

export interface SwapQuoteQuery {
  /** Every input the quote depends on. */
  key: string
  /** The network and source the fee belongs to, and its route: a fee carries only within both. */
  scope: string
  route: string
  args: SwapArgs
  simulate: SimulateSwap
}

/** A new key waits this long first, so typing simulates only the amount it settles on. */
const DEBOUNCE_MS = 300

/**
 * A swap route's simulation, re-run every {@link SWAP_QUOTE_REFRESH_MS} while a view prices it. A
 * failed one leaves the route unavailable: there is no fallback tip to offer the relayer.
 */
export const swapQuotes = (page: PageFacts) =>
  heldPoll("swapQuote", {
    key: ({ key }: SwapQuoteQuery) => key,
    every: SWAP_QUOTE_REFRESH_MS,
    read: async ({ scope, route, args, simulate }, { signal, woken }): Promise<SwapQuoteAnswer> => {
      if (woken) {
        const settled = new Promise<void>((resolve) => setTimeout(resolve, DEBOUNCE_MS))
        await within(settled, "swapQuote", { signal })
      }
      return { scope, route, quote: await simulate(args, page) }
    },
  })
