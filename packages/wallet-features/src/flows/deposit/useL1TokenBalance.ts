import {
  UNREAD,
  type QueryState,
  type L1Balances,
  type L1TokenBalance,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { Address } from "viem"

const answer = (s: QueryState<L1TokenBalance>) => (s.status === "ready" ? s.value : undefined)

export function useL1TokenBalance(
  { page }: { page: { l1Balance: L1Balances } },
  opts: {
    account: Address | null
    token?: Address
  },
): L1TokenBalance | undefined {
  const { account, token } = opts
  return useStore(account ? page.l1Balance(account, token) : UNREAD, answer)
}
