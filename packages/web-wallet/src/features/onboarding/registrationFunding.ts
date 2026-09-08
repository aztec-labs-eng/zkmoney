import { useEffect, useState } from "react"
import type { Address } from "viem"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { readFundingTransfers } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

export interface RegistrationFunding {
  from: Address
  txHash: string
  /** Total funded across every transfer in, base units. `from`/`txHash` pin the first (the funder). */
  amount: bigint
}

/**
 * Who funded the SIPA, with which tx and how much, read from the token's Transfer logs: the record
 * only stamps the hash, and only once a tick has seen the deposit. `amount` sums every transfer in
 * so a topped-up deposit reports its full gross, matching the registration machine's own funding
 * sum; `from`/`txHash` name the first (originating) transfer. Undefined while the read is out.
 */
export function useFundingTransfer(record: PendingRegistrationRecord | null) {
  const [funding, setFunding] = useState<RegistrationFunding>()
  const token = record?.depositToken
  const sipa = record?.sipaAddress
  useEffect(() => {
    if (!token || !sipa) return
    let live = true
    readFundingTransfers(l1PublicClient(getConfig()), token as Address, sipa as Address)
      .then((transfers) => {
        const first = transfers[0]
        if (live && first) {
          const total = transfers.reduce((sum, t) => sum + t.amount, 0n)
          setFunding({ from: first.from, txHash: first.txHash, amount: total })
        }
      })
      .catch((err) => console.warn("funding transfer read failed", err))
    return () => {
      live = false
    }
  }, [token, sipa])
  return funding
}
