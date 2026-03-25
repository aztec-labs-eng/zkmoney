import { useMemo } from "react"
import { useAssetContext } from "src/contexts"

/**
 * Derives balance from asset context.
 * Returns formatted USD balance and raw USDC balance.
 */
export function useBalance() {
  const { assets } = useAssetContext()

  return useMemo(() => {
    const usdcAsset = assets?.find((a) => a.symbol === "USDC") ?? null
    const balanceUsd = usdcAsset ? usdcAsset.balance * usdcAsset.price : 0
    const usdcBalance = usdcAsset ? usdcAsset.balance : 0

    return {
      totalBalanceUsd: balanceUsd.toFixed(2),
      usdcBalance: usdcBalance.toFixed(2),
      usdcAsset,
    }
  }, [assets])
}
