import { useEffect, useState } from "react"
import { parseAbi, type Address } from "viem"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"

const BALANCE_ABI = parseAbi(["function balanceOf(address) view returns (uint256)"])
const POLL_MS = 5_000

/**
 * The deposit address's balance across every accepted token, polled while the step waits on it, so
 * the screen can say "received" the moment the transfer lands instead of on the registration
 * machine's next tick. Each balance is scaled into fee-token base units before summing (mainnet
 * USDC/USDT are 6-dec; the pool swaps them ~1:1 at sweep). Presentation only: the machine's own L1
 * reads stay the custody source of truth.
 */
export function useDepositWatch(
  config: WebWalletConfig,
  watch: { tokens: readonly { token: Address; scale: bigint }[]; address: Address } | null,
): bigint {
  const [observed, setObserved] = useState<{
    tokensKey: string
    address: Address
    balance: bigint
  }>()
  const address = watch?.address
  // Key the effect on the token set's identity, not the array reference callers rebuild per render.
  const tokensKey = watch?.tokens.map((t) => `${t.token}:${t.scale}`).join(",")
  const tokensRef = watch?.tokens
  useEffect(() => {
    if (!tokensRef?.length || !address || tokensKey === undefined) return
    const tokens = tokensRef
    const key = tokensKey
    let live = true
    const client = l1PublicClient(config)
    const read = async () => {
      try {
        const balances = await Promise.all(
          tokens.map(({ token, scale }) =>
            client
              .readContract({
                address: token,
                abi: BALANCE_ABI,
                functionName: "balanceOf",
                args: [address],
              })
              .then((seen) => seen * scale),
          ),
        )
        if (live)
          setObserved({
            tokensKey: key,
            address,
            balance: balances.reduce((sum, b) => sum + b, 0n),
          })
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tokensKey stands in for tokensRef
  }, [config, tokensKey, address])
  // Never carry the previous address's balance into a newly selected registration.
  return observed && observed.tokensKey === tokensKey && observed.address === address
    ? observed.balance
    : 0n
}
