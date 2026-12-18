import { bestEffort } from "@obsidion/core/errors"
import { within, type Needs, type Ready } from "../runtime/runtime"
import type { Query, QueryFactory } from "../runtime/query"
import { fasterWithdrawalOffer, type QuotedOffer } from "./fasterWithdrawal"
import type { FasterWithdrawalQuote } from "./fasterWithdrawalQuote"
import { SWAP_QUOTE_MAX_AGE_MS, SWAP_QUOTE_REFRESH_MS } from "./swapQuotes"

/**
 * The account's faster option, quoted again every {@link SWAP_QUOTE_REFRESH_MS} while a view offers
 * it, since waiting moves the burn later in its epoch. A quote that fails, or runs past
 * {@link SWAP_QUOTE_MAX_AGE_MS} and is aborted, offers nothing as of when it ended. It quotes once
 * `needs` are ready. `now` stamps each quote. Each call is its own query, which keeps one bridge's
 * offer apart from another's; `name` labels it.
 */
export function fasterOffers<N extends Needs>(
  query: QueryFactory,
  needs: N,
  load: (signal: AbortSignal, ready: Ready<N>) => Promise<FasterWithdrawalQuote>,
  now: () => number,
  name = "fasterOffer",
) {
  return keyedFasterOffers<[], N>(
    query,
    needs,
    (_key, signal, ready) => load(signal, ready),
    now,
    name,
  )()
}

/** {@link fasterOffers} with one offer per key, such as each investing asset's own bridge. */
export function keyedFasterOffers<A extends unknown[], N extends Needs>(
  query: QueryFactory,
  needs: N,
  load: (key: A, signal: AbortSignal, ready: Ready<N>) => Promise<FasterWithdrawalQuote>,
  now: () => number,
  name: string,
): Query<A, QuotedOffer> {
  return query<A, QuotedOffer, N>(name, {
    needs,
    load: async (...args) => {
      const ready = args[args.length - 1] as Ready<N>
      const signal = args[args.length - 2] as AbortSignal
      const key = args.slice(0, -2) as unknown as A
      const quotedAt = now()
      const quoting = new AbortController()
      const quoted = await bestEffort(
        "unknown",
        within(load(key, quoting.signal, ready), name, {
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
  })
}

export type FasterOffer = ReturnType<typeof fasterOffers>
