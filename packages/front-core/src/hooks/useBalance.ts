import { useMemo } from "react"
import { useAssetContext } from "src/contexts"
import { selectWalletAsset } from "../utils/tokenIdentity"

/**
 * Derives balance from asset context.
 * Returns formatted USD balance and the raw wallet-token balance.
 */
export function useBalance() {
  const { assets, liveAssetsLoaded, tokenService } = useAssetContext()
  const activeAddress = tokenService?.tokenAddressOrNull?.toString() ?? null

  return useMemo(() => {
    const boldAsset = selectWalletAsset(assets, activeAddress)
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
      // The display gate: holding a placeholder past this point hides the
      // hydrated balance the cache exists to show. A resolved asset is enough,
      // and so is a completed live fetch that legitimately found none — but an
      // ambiguous cache the selector declined to guess at is NOT, or the
      // placeholder gives way to a confident $0 that may not be the truth.
      balanceKnown: liveAssetsLoaded || boldAsset !== null,
    }
  }, [assets, liveAssetsLoaded, activeAddress])
}
