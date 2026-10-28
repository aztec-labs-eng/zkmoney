/**
 * Creator-side paylink upkeep: rebuilds the sent paylink rows this browser never had from the
 * account's own funding `Transfer` copies, then sweeps sent rows against the on-chain nullifier —
 * once the wallet is live, whenever the tab becomes visible, and on a timer while it stays visible.
 * The reconciler flips sent rows to claimed, which stamps the `claimedAt` the bell's entry reads,
 * and fires the `paylinkClaimed` event an open detail sheet listens to.
 */

import { useEffect } from "react"
import {
  PaylinkClaimReconciler,
  bootPriority,
  checkSpentViaPaylinkService,
  createTransferEventSource,
  getActiveNetworkId,
  rebuildPaylinks,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import { PaylinkService, encodePaylinkInline } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { useSession } from "../../platform/session"
import { markPaylinksRescanned, providePaylinkRescan } from "../paylink/paylinkRescanState"

const SWEEP_MS = 60_000

let active: PaylinkClaimReconciler | undefined

/** Recheck one sent paylink row against the chain through the mounted sweep; no-op before it mounts. */
export function recheckPaylinkClaim(txHash: string): Promise<void> {
  return active?.reconcileTxHash(txHash) ?? Promise.resolve()
}

export function PaylinkClaimMount(): null {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { activity, db } = useSession()

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !tokenService || !contractService) return
    const controller = new AbortController()
    const accountAddress = obsidionAccount.getAddress().toString()
    const paylinkService = new PaylinkService(
      obsidionWallet,
      obsidionAccount,
      tokenService,
      contractService,
    )
    const reconciler = new PaylinkClaimReconciler({
      checkSpent: checkSpentViaPaylinkService(paylinkService),
      storage: activity,
      getActiveAccount: () => accountAddress,
    })
    active = reconciler
    /** Whether the pass read every link the account made. */
    const rescan = async (): Promise<boolean> => {
      await bootPriority.whenReady("paylinkRescan")
      if (controller.signal.aborted) return false
      // Cached once the account is unlocked; a locked wallet skips this pass.
      const masterSecret = await getSecretKey()
      if (!masterSecret || controller.signal.aborted) return false
      // Stamped from the pinned identity at boot; the rows this rebuild writes are scoped to it.
      const networkId = getActiveNetworkId()
      if (!networkId) {
        console.warn("[PaylinkClaimMount] no active network id; paylink rebuild skipped")
        return false
      }
      const token = await tokenService.fetchTokenInformation()
      const { complete } = await rebuildPaylinks({
        source: createTransferEventSource({
          wallet: obsidionWallet,
          tokenAddress: token.address,
          accountAddress,
          contractService,
        }),
        accountAddress,
        masterSecret,
        networkId,
        endpointScope: getConfig().nodeEndpointDigest,
        signal: controller.signal,
        paylinkService,
        linkFor: (params) => `${location.origin}/link#${encodePaylinkInline(params)}`,
        store: activity,
        db,
        token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
      })
      return complete
    }
    /**
     * One pass; resolves once marked, with whether it read every link. The claim sweep after it only
     * settles stored rows, so a caller waiting for new links does not wait for it.
     */
    const pass = async (): Promise<boolean> => {
      if (controller.signal.aborted || document.visibilityState !== "visible") return false
      const complete = await rescan().catch((err) => {
        console.warn("[PaylinkClaimMount] paylink rescan failed", err)
        return false
      })
      if (controller.signal.aborted) return false
      markPaylinksRescanned(accountAddress, complete)
      void reconciler.reconcile()
      return complete
    }
    const run = () => void pass()
    const withdrawRescan = providePaylinkRescan(pass)
    run()
    document.addEventListener("visibilitychange", run)
    const timer = setInterval(run, SWEEP_MS)
    return () => {
      controller.abort()
      withdrawRescan()
      clearInterval(timer)
      document.removeEventListener("visibilitychange", run)
      if (active === reconciler) active = undefined
    }
  }, [obsidionWallet, obsidionAccount, tokenService, contractService, activity, db])

  return null
}
