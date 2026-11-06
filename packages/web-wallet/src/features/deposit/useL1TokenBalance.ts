import { useEffect, useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import type { Address } from "viem"
import { useSession } from "../../session/session"
import { readL1DepositTokenBalance, type L1TokenBalance } from "./l1DepositTokenBalance"
import type { Pace } from "@obsidion/core/cadence"

export type { L1TokenBalance }

/** Funds can arrive from another tab or app, such as a faucet mint, while the form is open. */
export const L1_BALANCE_REFRESH_MS = 15_000

/**
 * The connected wallet's L1 balance of `token` (default: the manifest token). It is read again
 * while open and whenever the page regains focus. The receive form uses it as the amount ceiling.
 */
export function useL1TokenBalance(opts: {
  account: Address | null
  wrongChain: boolean
  token?: Address
  /** The page's: the refresh is a poll. */
  pace: Pick<Pace, "every">
}): L1TokenBalance | undefined {
  const { account, wrongChain, token, pace } = opts
  const { page } = useSession()
  const [balance, setBalance] = useState<L1TokenBalance>()

  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    setBalance(undefined)
    if (!account || wrongChain) return
    let live = true
    // Only the newest read lands, so a slow older one cannot undo it.
    let latest = 0
    const read = () => {
      const id = ++latest
      // A failed refresh keeps the last balance read.
      return bestEffort(
        "balance.unread",
        readL1DepositTokenBalance(account, token, page).then((next) => {
          // A new object on every read, so it clears any shortfall a rejected transfer reported.
          if (live && id === latest) setBalance(next)
        }),
      )
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") void read()
    }
    void read()
    // eslint-disable-next-line local/timer-in-view -- ZKM-1630
    const timer = pace.every(L1_BALANCE_REFRESH_MS, read)
    window.addEventListener("focus", read)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      live = false
      timer()
      window.removeEventListener("focus", read)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [account, wrongChain, token, page, pace])

  return balance
}
