import { useState } from "react"
import {
  memoryStore,
  type QueryState,
  type ReadonlyStore,
  type L1Balances,
  type L1TokenBalance,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { Address } from "viem"

const answer = (s: QueryState<L1TokenBalance>) => (s.status === "ready" ? s.value : undefined)

/**
 * The connected wallet's L1 balance of `token` (default: the manifest token), from the page's
 * query. The receive form uses it as the amount ceiling.
 */
export function useL1TokenBalance(
  { page }: { page: { l1Balance: L1Balances } },
  opts: {
    account: Address | null
    token?: Address
  },
): L1TokenBalance | undefined {
  const { account, token } = opts
  // No wallet connected: nothing to read.
  const [unread] = useState<ReadonlyStore<QueryState<never>>>(
    () => memoryStore({ status: "pending", refreshing: false } as const).readonly,
  )
  return useStore(account ? page.l1Balance(account, token) : unread, answer)
}
