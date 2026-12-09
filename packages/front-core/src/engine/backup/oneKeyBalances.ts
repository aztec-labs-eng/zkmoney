import type { Query, QueryFactory } from "../runtime/query"
import type { Needs, Ready } from "../runtime/runtime"
import type { TokenAmount } from "./backupRotations"

/** A paylink refund that lands pays the one-key account, so Home reads it again while it shows. */
const ONE_KEY_BALANCE_REFRESH_MS = 15_000

/** The one-key account's balance in each token a backup passkey add moves, by that account. */
export type OneKeyBalances = Query<[account: string], TokenAmount[]>

/**
 * What the one-key account holds while a backup passkey add has yet to plan its first move run,
 * which Home counts beside the two-key account's own balance. Read once `needs` are ready, and
 * again while subscribed.
 */
export function oneKeyBalances<N extends Needs>(
  query: QueryFactory,
  needs: N,
  read: (account: string, signal: AbortSignal, ready: Ready<N>) => Promise<TokenAmount[]>,
): OneKeyBalances {
  return query<[account: string], TokenAmount[], N>("oneKeyBalances", {
    needs,
    load: read,
    poll: ONE_KEY_BALANCE_REFRESH_MS,
  })
}
