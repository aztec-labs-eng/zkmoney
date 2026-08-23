/**
 * Creator-side paylink claim detection: sweeps sent paylink rows against the on-chain nullifier
 * (`PaylinkService.isPaylinkClaimed`) once the wallet is live and whenever the tab becomes
 * visible. The reconciler owns the isClaimed write and the `paylinkClaimed` event the
 * notification producer listens to.
 */

import { useEffect } from "react"
import {
  PaylinkClaimReconciler,
  refundParamsFromRow,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  type CheckSpent,
} from "@obsidion/front-core"
import { PaylinkService, type ContractName } from "@obsidion/sdk"

export function PaylinkClaimMount(): null {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !tokenService || !contractService) return
    const paylinkService = new PaylinkService(
      obsidionWallet,
      obsidionAccount,
      tokenService,
      contractService,
    )
    // One node read per row; a failed row is left out (unknown, never "unspent").
    const checkSpent: CheckSpent = async (rows) => {
      const result = new Map<string, boolean>()
      for (const row of rows) {
        try {
          const params = await refundParamsFromRow(row)
          if (!params?.taggingPublicKey) continue
          const spent = await paylinkService.isPaylinkClaimed(
            params.paylinkType as ContractName,
            params.initHash,
            params.secret,
            params.taggingPublicKey,
          )
          result.set(row.txHash, spent)
        } catch (err) {
          console.warn("[PaylinkClaimMount] checkSpent row failed:", row.txHash, err)
        }
      }
      return result
    }
    const reconciler = new PaylinkClaimReconciler({
      checkSpent,
      getActiveAccount: () => obsidionAccount.getAddress().toString(),
    })
    const run = () => {
      if (document.visibilityState === "visible") void reconciler.reconcile()
    }
    run()
    document.addEventListener("visibilitychange", run)
    return () => document.removeEventListener("visibilitychange", run)
  }, [obsidionWallet, obsidionAccount, tokenService, contractService])

  return null
}
