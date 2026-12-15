import { bestEffort } from "@obsidion/core/errors"
import { within, type Needs, type Ready } from "../runtime/runtime"
import type { QueryFactory } from "../runtime/query"
import { fasterWithdrawalOffer, type QuotedOffer } from "./fasterWithdrawal"
import type { FasterWithdrawalQuote } from "./fasterWithdrawalQuote"
import { SWAP_QUOTE_MAX_AGE_MS, SWAP_QUOTE_REFRESH_MS } from "./swapQuotes"

/**
 * The account's faster option, quoted again every {@link SWAP_QUOTE_REFRESH_MS} while a view offers
 * it, since waiting moves the burn later in its epoch. A quote that fails, or runs past
 * {@link SWAP_QUOTE_MAX_AGE_MS} and is aborted, offers nothing as of when it ended. It quotes once
 * `needs` are ready. `now` stamps each quote.
 */
export function fasterOffers<N extends Needs>(
  query: QueryFactory,
  needs: N,
  load: (signal: AbortSignal, ready: Ready<N>) => Promise<FasterWithdrawalQuote>,
  now: () => number,
) {
  return query<[], QuotedOffer, N>("fasterOffer", {
    needs,
    load: async (signal, ready) => {
      const quotedAt = now()
      const quoting = new AbortController()
      const quoted = await bestEffort(
        "unknown",
        within(load(quoting.signal, ready), "fasterOffer", {
          ms: SWAP_QUOTE_MAX_AGE_MS,
          signal,
        }).finally(() => quoting.abort()),
      )
      return quoted
        ? {
            offer: fasterWithdrawalOffer(quoted),
            eta: { standardSeconds: quoted.estimate.standardEtaSeconds },
            quotedAt,
          }
        : { quotedAt: now() }
    },
    poll: SWAP_QUOTE_REFRESH_MS,
  })()
}

export type FasterOffer = ReturnType<typeof fasterOffers>
