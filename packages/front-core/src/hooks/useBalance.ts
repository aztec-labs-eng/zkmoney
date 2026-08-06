import { useMemo } from "react"
import { useAssetContext } from "src/contexts"

/**
 * Derives balance from asset context.
 * Returns formatted USD balance and raw BOLD balance.
 */
export function useBalance() {
  const { assets, liveAssetsLoaded } = useAssetContext()

  return useMemo(() => {
    const boldAsset = assets?.find((a) => a.symbol === "BOLD") ?? null
    const balanceUsd = boldAsset ? boldAsset.balance * boldAsset.price : 0
    const boldBalance = boldAsset ? boldAsset.balance : 0

    return {
      totalBalanceUsd: balanceUsd.toFixed(2),
      boldBalance: boldBalance.toFixed(2),
      boldAsset,
      // True once an on-chain fetch has completed this session (a failed load
      // keeps the previous value). Cache-hydrated cold-start balances do NOT
      // set it — they are display-only, so overspend gating never trusts a
      // stale value. `boldAsset` alone can't signal this: zero-balance assets
      // are filtered out, so it stays null forever for an empty account.
      assetsLoaded: liveAssetsLoaded,
      // True as soon as ANY balance exists to render — cache-hydrated or
      // live. The display gate: a loading placeholder held beyond this point
      // hides the hydrated balance the cache exists to show.
      balanceKnown: assets !== null,
    }
  }, [assets, liveAssetsLoaded])
}
