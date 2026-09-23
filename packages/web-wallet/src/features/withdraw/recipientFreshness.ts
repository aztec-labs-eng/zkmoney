/**
 * Whether a withdrawal recipient still looks unused.
 *
 * Funding a brand-new address is what keeps a withdrawal unlinked: send to an address you have
 * used before and the two withdrawals are tied together on chain, which is the whole property the
 * flow protects. Neither signal below is a verdict — an address can have a history this device
 * cannot see — so both read as warnings the user may go past, never as blocks.
 */
import { useEffect, useState } from "react"
import { isAddress, type Address } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

/**
 * True when this browser has already withdrawn to `recipient`. Only this browser: the store is
 * device-local, so another browser's withdrawals to the same address leave no trace here.
 */
export function hasWithdrawnTo(records: readonly WithdrawalRecord[], recipient: string): boolean {
  if (!isAddress(recipient)) return false
  const target = recipient.toLowerCase()
  return records.some((record) => record.recipient.toLowerCase() === target)
}

/**
 * The recipient's L1 ETH balance, or undefined while it is unknown — still loading, not an
 * address yet, or an RPC that would not answer. Undefined stays silent rather than claiming a
 * fresh address on a failed probe.
 */
export function useRecipientEthBalance(recipient: string, enabled: boolean): bigint | undefined {
  const [balance, setBalance] = useState<bigint>()

  useEffect(() => {
    if (!enabled || !isAddress(recipient)) {
      setBalance(undefined)
      return
    }
    let active = true
    setBalance(undefined)
    void (async () => {
      try {
        const next = await l1PublicClient(getConfig()).getBalance({
          address: recipient as Address,
        })
        if (active) setBalance(next)
      } catch {
        if (active) setBalance(undefined)
      }
    })()
    return () => {
      active = false
    }
  }, [recipient, enabled])

  return balance
}

/** True only when the probe answered and the address holds something. */
export function holdsEth(balance: bigint | undefined): boolean {
  return balance !== undefined && balance > 0n
}
