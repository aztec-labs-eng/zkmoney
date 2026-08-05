import { useMemo } from "react"
import { useAssetContext } from "src/contexts"

/**
 * Derives balance from asset context.
 * Returns formatted USD balance and raw BOLD balance.
 */
export function useBalance() {
  const { assets } = useAssetContext()

  return useMemo(() => {
    const boldAsset = assets?.find((a) => a.symbol === "BOLD") ?? null
    const balanceUsd = boldAsset ? boldAsset.balance * boldAsset.price : 0
    const boldBalance = boldAsset ? boldAsset.balance : 0

    return {
      totalBalanceUsd: balanceUsd.toFixed(2),
      boldBalance: boldBalance.toFixed(2),
      boldAsset,
      // True once a balance is known — an on-chain fetch completed, or cached
      // last-known balances hydrated at startup (a failed load keeps the
      // previous value). `boldAsset` alone can't signal this: zero-balance
      // assets are filtered out, so it stays null forever for an empty account.
      assetsLoaded: assets !== null,
    }
  }, [assets])
}
