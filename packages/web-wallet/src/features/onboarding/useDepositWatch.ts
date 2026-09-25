import { useEffect, useState } from "react"
import { parseAbi, type Address } from "viem"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { swappedFundingTokens } from "../deposit/loadDepositFacts"

const BALANCE_ABI = parseAbi(["function balanceOf(address) view returns (uint256)"])
const POLL_MS = 5_000

/**
 * The deposit address's token balance, polled while the step waits on it, so the screen can say
 * "received" the moment the transfer lands instead of on the registration machine's next tick.
 * Presentation only: the machine's own L1 reads stay the custody source of truth.
 */
export function useDepositWatch(
  config: WebWalletConfig,
  watch: { token: Address; address: Address } | null,
): bigint {
  const [observed, setObserved] = useState<{ at: string; balance: bigint }>()
  const token = watch?.token
  const address = watch?.address
  const at = `${token}:${address}`
  useEffect(() => {
    if (!token || !address) return
    let live = true
    const client = l1PublicClient(config)
    const read = async () => {
      try {
        // Largest across accepted tokens, in the manifest token's units.
        const balances = await Promise.all(
          [{ address: token, balanceScale: 1n }, ...swappedFundingTokens(config.network)].map(
            async (t) =>
              (await client.readContract({
                address: t.address,
                abi: BALANCE_ABI,
                functionName: "balanceOf",
                args: [address],
              })) * t.balanceScale,
          ),
        )
        const seen = balances.reduce((a, b) => (b > a ? b : a), 0n)
        // Same balance at the same address is the same state: re-storing it would re-run this effect.
        if (live)
          setObserved((prev) =>
            prev?.at === at && prev.balance === seen ? prev : { at, balance: seen },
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
  return observed?.at === at ? observed.balance : 0n
}
