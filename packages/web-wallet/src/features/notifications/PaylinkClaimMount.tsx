/**
 * Creator-side paylink claim detection: sweeps sent paylink rows against the on-chain nullifier
 * once the wallet is live and whenever the tab becomes visible. The reconciler owns the
 * isClaimed write and the `paylinkClaimed` event the notification producer listens to.
 */

import { useEffect } from "react"
import {
  PaylinkClaimReconciler,
  checkSpentViaPaylinkService,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import { PaylinkService } from "@obsidion/sdk"

export function PaylinkClaimMount(): null {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !tokenService || !contractService) return
    const reconciler = new PaylinkClaimReconciler({
      checkSpent: checkSpentViaPaylinkService(
        new PaylinkService(obsidionWallet, obsidionAccount, tokenService, contractService),
      ),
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
