import type { Query, QueryFactory } from "../runtime/query"
import type { Address } from "viem"
import type { L1TokenBalance } from "./l1DepositTokenBalance"

const L1_BALANCE_REFRESH_MS = 15_000

type Key = [account: Address, token: Address | undefined]

export type L1Balances = Query<Key, L1TokenBalance>

export function l1Balances(
  query: QueryFactory,
  read: (account: Address, token: Address | undefined) => Promise<L1TokenBalance>,
): L1Balances {
  return query<Key, L1TokenBalance>("l1TokenBalance", {
    load: (account, token) => read(account, token),
    poll: L1_BALANCE_REFRESH_MS,
  })
}
