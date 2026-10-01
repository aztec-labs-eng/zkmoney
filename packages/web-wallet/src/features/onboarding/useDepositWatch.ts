import { useEffect, useState } from "react"
import type { Address } from "viem"
import { readSipaHolding } from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { sipaFundingTokens } from "../deposit/loadDepositFacts"

const POLL_MS = 5_000

/** What the address holds, in fee-token units, and the token holding it once there is one. */
export interface DepositWatch {
  balance: bigint
  token?: Address
}

const NOTHING: DepositWatch = { balance: 0n }

/**
 * The deposit address's largest token balance, polled while the step waits on it, so the screen
 * can say "received" the moment the transfer lands instead of on the registration machine's next
 * tick. Presentation only: the machine's own L1 reads stay the custody source of truth.
 */
export function useDepositWatch(
  config: WebWalletConfig,
  watch: { token: Address; address: Address } | null,
): DepositWatch {
  const [observed, setObserved] = useState<{ at: string } & DepositWatch>()
  const token = watch?.token
  const address = watch?.address
  const at = `${token}:${address}`
  useEffect(() => {
    if (!token || !address) return
    let live = true
    const client = l1PublicClient(config)
    const read = async () => {
      try {
        const holding = await readSipaHolding(
          client,
          address,
          sipaFundingTokens(config.network, token),
        )
        const seen = holding.status.scaledBalance
        const held = seen > 0n ? holding.token.address : undefined
        // Same balance at the same address is the same state: re-storing it would re-run this effect.
        if (live)
          setObserved((prev) =>
            prev?.at === at && prev.balance === seen && prev.token === held
              ? prev
              : { at, balance: seen, token: held },
          )
      } catch (err) {
        console.warn("deposit balance read failed", err)
      }
    }
    void read()
    const timer = setInterval(() => void read(), POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [config, token, address, at])
  // Never carry the previous address's balance into a newly selected registration.
  return observed?.at === at ? observed : NOTHING
}
