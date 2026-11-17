import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  fasterOffers,
  memoryStore,
  queries,
  swapQuotes,
  type ExecutorTerms,
  type LoadFasterWithdrawal,
  type QueryDeps,
  type SwapArgs,
  type SwapQuote,
} from "@obsidion/front-core"
import type { WithdrawQuoteReads } from "../../src/app/withdraw"
import type { WithdrawSpeed } from "../../src/app/withdrawSpeed"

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

/**
 * An account's speed quote on a page of its own, or on `page`, read by `load`. Without one it has
 * already answered with nothing when a flow opens. Each burn's time joins `kept`.
 */
export function speedOf(
  over: { load?: LoadFasterWithdrawal; kept?: number[]; page?: QueryDeps } = {},
): WithdrawSpeed {
  const page = over.page ?? {
    pace: createPace(),
    visible: memoryStore(true),
    now: () => Date.now(),
  }
  const quote = fasterOffers(
    queries(page),
    over.load ?? (() => Promise.reject(new WalletError("unknown", "no speed quote"))),
    page.now,
  )
  if (!over.load) void quote.read()
  return {
    quote,
    record: async (ms) => {
      over.kept?.push(ms)
    },
  }
}
