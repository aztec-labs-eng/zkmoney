import { memoryStore, useStore } from "@obsidion/front-core"
import type { Address } from "viem"
import { useSession } from "../../session/session"
import type { L1TokenBalance } from "./l1DepositTokenBalance"

export type { L1TokenBalance }

const UNREAD = memoryStore(undefined).readonly

/**
 * The connected wallet's L1 balance of `token` (default: the manifest token), read again while
 * open and when the window regains focus. A failed read keeps the last balance. The receive form
 * uses it as the amount ceiling.
 */
export function useL1TokenBalance(opts: {
  account: Address | null
  wrongChain: boolean
  token?: Address
}): L1TokenBalance | undefined {
  const { account, wrongChain, token } = opts
  const { l1Balances } = useSession()
  return useStore(account && !wrongChain ? l1Balances.read({ account, token }) : UNREAD)?.value
}
