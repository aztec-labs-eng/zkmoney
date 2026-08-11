import { useEffect, useState } from "react"
import type { Address } from "viem"
import {
  readL1DepositTokenBalance,
  type L1TokenBalance,
} from "./l1DepositTokenBalance"

export type { L1TokenBalance }

/**
 * Connected wallet's L1 deposit-token balance for the receive form gate.
 * Cleared on account/chain change (not on refresh); re-reads on window focus so a top-up
 * outside this tab updates the overspend check without a full reload.
 */
export function useL1TokenBalance(opts: {
  account: Address | null
  wrongChain: boolean
}): L1TokenBalance | undefined {
  const { account, wrongChain } = opts
  const [balance, setBalance] = useState<L1TokenBalance>()
  const [tick, setTick] = useState(0)

  // Only a new account or chain invalidates what's held — never a plain refresh. `overspent` needs
  // a known balance, so blanking it re-opens the gate for the length of the read, with the
  // over-balance amount still in the field.
  useEffect(() => {
    setBalance(undefined)
  }, [account, wrongChain])

  // The transfer spends the connected wallet's L1 token balance, so the form has to know it —
  // otherwise any number is accepted and the shortfall only shows up as a reverted transfer the
  // user has already paid gas for.
  useEffect(() => {
    if (!account || wrongChain) return
    let live = true
    readL1DepositTokenBalance(account)
      .then((next) => {
        if (live) setBalance(next)
      })
      // Fail open — a late gate is better than one that blocks an affordable deposit because an
      // RPC blinked, and the gateway re-checks before it moves anything.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [account, wrongChain, tick])

  // Funding the connected wallet means leaving this tab. Re-reading on the way back is what keeps
  // the gate from holding a balance the user has since topped up, with a reload as the only way out.
  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    window.addEventListener("focus", bump)
    return () => window.removeEventListener("focus", bump)
  }, [])

  return balance
}
