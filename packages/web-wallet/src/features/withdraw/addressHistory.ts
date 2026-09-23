import { useEffect, useState } from "react"
import { isAddress, type Address } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

/** What L1 already knows about an address: nothing yet, nothing at all, or a footprint. */
export type AddressHistory = "unknown" | "fresh" | "used"

export interface AddressFacts {
  balance: bigint
  nonce: number
  hasCode: boolean
}

/** A balance, a sent transaction or code all mean the address is already linked to something. */
export function classifyAddressHistory(facts: AddressFacts): "fresh" | "used" {
  return facts.balance > 0n || facts.nonce > 0 || facts.hasCode ? "used" : "fresh"
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Whether this wallet already saved or withdrew to the address — the reuse a fresh destination avoids. */
export function isKnownDestination(
  recipient: string,
  saved: readonly { address: string }[],
  records: readonly { recipient: string }[],
): boolean {
  return (
    saved.some((w) => same(w.address, recipient)) ||
    records.some((r) => same(r.recipient, recipient))
  )
}

async function readAddressFacts(address: Address): Promise<AddressFacts> {
  const client = l1PublicClient(getConfig())
  const [balance, nonce, code] = await Promise.all([
    client.getBalance({ address }),
    client.getTransactionCount({ address }),
    client.getCode({ address }),
  ])
  return { balance, nonce, hasCode: !!code && code !== "0x" }
}

/**
 * L1 history of each address, keyed by its lowercased form. An address stays "unknown" while it loads
 * and when the RPC will not answer: the check nudges, it never blocks a withdrawal.
 */
export function useAddressHistories(addresses: readonly string[]): Record<string, AddressHistory> {
  const key = addresses
    .filter((a) => isAddress(a))
    .map((a) => a.toLowerCase())
    .join(",")
  const [histories, setHistories] = useState<Record<string, AddressHistory>>({})

  useEffect(() => {
    setHistories({})
    if (!key) return
    let active = true
    for (const address of key.split(",")) {
      readAddressFacts(address as Address)
        .then(classifyAddressHistory, (): AddressHistory => "unknown")
        .then((history) => {
          if (active) setHistories((current) => ({ ...current, [address]: history }))
        })
    }
    return () => {
      active = false
    }
  }, [key])

  return histories
}

export function useAddressHistory(recipient: string, enabled = true): AddressHistory {
  const histories = useAddressHistories(enabled && isAddress(recipient) ? [recipient] : [])
  return histories[recipient.toLowerCase()] ?? "unknown"
}
