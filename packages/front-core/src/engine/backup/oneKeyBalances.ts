import type { Query, QueryFactory } from "../runtime/query"
import type { Needs, Ready } from "../runtime/runtime"
import type { TokenAmount } from "./backupRotations"

const ONE_KEY_BALANCE_REFRESH_MS = 15_000

export type OneKeyBalances = Query<[account: string], TokenAmount[]>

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
