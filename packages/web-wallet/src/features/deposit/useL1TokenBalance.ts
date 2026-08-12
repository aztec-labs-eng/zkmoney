import { useEffect, useState } from "react"
import type { Address } from "viem"
import { readL1DepositTokenBalance, type L1TokenBalance } from "./l1DepositTokenBalance"

export type { L1TokenBalance }

/**
 * Fetches the connected wallet's L1 deposit-token balance once per account/chain.
 * The receive form uses that value as the amount ceiling while typing.
 */
export function useL1TokenBalance(opts: {
  account: Address | null
  wrongChain: boolean
}): L1TokenBalance | undefined {
  const { account, wrongChain } = opts
  const [balance, setBalance] = useState<L1TokenBalance>()

  useEffect(() => {
    if (!account || wrongChain) {
      setBalance(undefined)
      return
    }
    let live = true
    setBalance(undefined)
    readL1DepositTokenBalance(account)
      .then((next) => {
        if (live) setBalance(next)
      })
      .catch(() => {
        if (live) setBalance(undefined)
      })
    return () => {
      live = false
    }
  }, [account, wrongChain])

  return balance
}
