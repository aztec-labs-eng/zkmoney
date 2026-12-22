import type { Query, QueryEntry, QueryFactory } from "../runtime/query"
import { within, type Needs, type Ready } from "../runtime/runtime"

export function linkVouchers<N extends Needs>(
  query: QueryFactory,
  needs: N,
  read: (fragment: string, tokenAddress: string | undefined, ready: Ready<N>) => Promise<number>,
): Query<[fragment: string, tokenAddress: string | undefined, deadlineMs: number], number> {
  return query<[fragment: string, tokenAddress: string | undefined, deadlineMs: number], number, N>(
    "linkVoucherUses",
    {
      needs,
      load: (fragment, tokenAddress, deadlineMs, signal, ready) =>
        within(read(fragment, tokenAddress, ready), "link voucher read", {
          ms: deadlineMs,
          signal,
        }),
      stale: 0,
    },
  )
}

export function newLinkVouchers(
  query: QueryFactory,
  read: () => Promise<boolean>,
): QueryEntry<boolean> {
  return query<[], boolean>("voucherAvailable", { load: () => read(), stale: 0 })()
}
