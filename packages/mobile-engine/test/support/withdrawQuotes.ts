import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  memoryStore,
  queries,
  swapQuotes,
  type ExecutorTerms,
  type QueryDeps,
  type SwapArgs,
  type SwapQuote,
} from "@obsidion/front-core"
import type { WithdrawQuoteReads } from "../../src/app/withdraw"

/**
 * A flow's quotes on a page of its own, or on `page`: the executor's terms come from `executor`,
 * and a swap is simulated by `simulate`, which refuses unless given.
 */
export function quotesOf(
  over: {
    executor?: () => Promise<ExecutorTerms>
    simulate?: (args: SwapArgs) => Promise<SwapQuote>
    page?: QueryDeps
  } = {},
): WithdrawQuoteReads {
  const query = queries(
    over.page ?? { pace: createPace(), visible: memoryStore(true), now: () => Date.now() },
  )
  return {
    executor: query<[], ExecutorTerms>("executor", {
      load: over.executor ?? (() => Promise.resolve({ fee: 0n, beneficiary: undefined })),
    })(),
    swap: swapQuotes(query, {
      active: () => Promise.resolve({} as OxideEnvTuple),
      token: () => Promise.reject(new WalletError("invariant", "no paylink")),
      simulate: over.simulate ?? (() => Promise.reject(new WalletError("unknown", "no swap"))),
    }),
  }
}
