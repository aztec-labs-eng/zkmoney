import { assertAllowancePays } from "../../core/sponsorship/allowanceState"
import type { Query, QueryEntry, QueryFactory } from "../runtime/query"
import { within, type Needs, type Ready } from "../runtime/runtime"

/**
 * The sponsored transactions a link's escrow still holds, read through `read` with the note's token
 * when a read already found it, once `needs` are ready. A read still out after `deadlineMs` fails,
 * since a timeout is unknown and never an empty voucher. Each new reader reads again: a cash-out
 * spends one.
 */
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

/**
 * Throws `sponsorship.feesTooHigh` where a voucher on `rail` cannot pay a batch that charges
 * `charge`. A voucher pays one batch of up to the rail's allowance, so only cheaper L1 gas sends
 * it.
 */
export function assertVoucherPays(rail: { allowance: bigint }, charge: bigint): void {
  const { allowance } = rail
  assertAllowancePays({ kind: "available", available: allowance, allowance, renews: false }, charge)
}
