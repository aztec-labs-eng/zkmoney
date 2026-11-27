import type { Query, QueryEntry, QueryFactory } from "../runtime/query"
import { within } from "../runtime/runtime"

/**
 * The sponsored transactions a link's escrow still holds, read through `read` with the note's token
 * when a read already found it. A read still out after `deadlineMs` fails, since a timeout is
 * unknown and never an empty voucher. Each new reader reads again: a cash-out spends one.
 */
export function linkVouchers(
  query: QueryFactory,
  read: (fragment: string, tokenAddress: string | undefined) => Promise<number>,
): Query<[fragment: string, tokenAddress: string | undefined, deadlineMs: number], number> {
  return query("linkVoucherUses", {
    load: (fragment, tokenAddress, deadlineMs, signal) =>
      within(read(fragment, tokenAddress), "link voucher read", { ms: deadlineMs, signal }),
    stale: 0,
  })
}

/**
 * Whether a link created now can carry a voucher, read through `read`. Each new reader reads again:
 * every sponsored send spends the allowance that pays for it.
 */
export function newLinkVouchers(
  query: QueryFactory,
  read: () => Promise<boolean>,
): QueryEntry<boolean> {
  return query<[], boolean>("voucherAvailable", { load: () => read(), stale: 0 })()
}
