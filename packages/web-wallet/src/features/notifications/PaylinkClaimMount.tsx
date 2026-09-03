/**
 * Creator-side paylink claim detection: sweeps sent paylink rows against the on-chain nullifier
 * once the wallet is live, whenever the tab becomes visible, and on a timer while it stays visible.
 * The reconciler owns the isClaimed write and the `paylinkClaimed` event the notification producer
 * listens to.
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

// ponytail: fixed cadence; drive it off new blocks if the RPC cost ever matters.
const SWEEP_MS = 60_000

let active: PaylinkClaimReconciler | undefined

/** Recheck one sent paylink row against the chain through the mounted sweep; no-op before it mounts. */
export function recheckPaylinkClaim(txHash: string): Promise<void> {
  return active?.reconcileTxHash(txHash) ?? Promise.resolve()
}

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
    active = reconciler
    const run = () => {
      if (document.visibilityState === "visible") void reconciler.reconcile()
    }
    run()
    document.addEventListener("visibilitychange", run)
    const timer = setInterval(run, SWEEP_MS)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", run)
      if (active === reconciler) active = undefined
    }
  }, [obsidionWallet, obsidionAccount, tokenService, contractService])

  return null
}
