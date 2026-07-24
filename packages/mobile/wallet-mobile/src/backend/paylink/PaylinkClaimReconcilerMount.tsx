/**
 * PaylinkClaimReconcilerMount — side-effect-only component that runs creator-side
 * paylink claim detection.
 *
 * It constructs a minimal `PaylinkService` (no registry / TEE signer —
 * `isPaylinkClaimed` is a pure node nullifier read) and supplies the front-core
 * `PaylinkClaimReconciler` with a `checkSpent` callback. The reconciler owns row
 * selection, claim-vs-refund classification, the monotonic `isClaimed` write, and
 * the `paylinkClaimed` event.
 *
 * Triggers: once on mount, on `AppState` → active, and via the
 * `receiveCatchUp` registry (so Home pull-to-refresh runs it too). No steady
 * interval. `recheckPaylinkClaim(txHash)` exposes the single-row path for the
 * detail-open tap.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  PaylinkClaimReconciler,
  getPaylinkServiceFactory,
  refundParamsFromRow,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  type PaylinkTransaction,
  type CheckSpent,
} from "@obsidion/front-core"
import { PaylinkService, ContractService, type ContractName } from "@obsidion/sdk"

import { registerReceiveCatchUp } from "../receiveCatchUp"
import {
  isCanonicalToolchainActive,
  withCanonicalToolchainLease,
} from "../../platform/generationToolchain"
import { logger } from "@/utils/logger"

// Module-level handle so the activity detail-open tap can fire a single-row
// recheck without prop-drilling. Set while the mount is active.
let activeReconciler: PaylinkClaimReconciler | null = null

/** Single-row claim recheck for the tapped paylink (detail-open path). No-op until mounted. */
export function recheckPaylinkClaim(txHash: string): void {
  if (!isCanonicalToolchainActive()) return
  const reconciler = activeReconciler
  if (!reconciler) return
  void withCanonicalToolchainLease(() => reconciler.reconcileTxHash(txHash))
}

export function PaylinkClaimReconcilerMount(): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()

  const accountRef = useRef(obsidionAccount)
  useEffect(() => {
    accountRef.current = obsidionAccount
  }, [obsidionAccount])

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !tokenService) return

    let disposed = false
    let cleanup: (() => void) | undefined

    void (async () => {
      // Generation seam: a v4-canonical device must use the v4-origin
      // PaylinkService (address derivation is version-sensitive) — same
      // switch as usePaylink.
      const factory = getPaylinkServiceFactory()
      const paylinkService = factory
        ? await factory({
            wallet: obsidionWallet,
            sender: obsidionAccount,
            tokenService,
            contractService: ContractService.getInstance(),
          })
        : new PaylinkService(
            obsidionWallet,
            obsidionAccount,
            tokenService,
            ContractService.getInstance(),
          )
      if (disposed) return

      // Resolve spentness per candidate row. `isPaylinkClaimed` issues one node
      // read per call (sequential here to avoid overlapping node RPC); a batched
      // single-read SDK helper is a deferred optimization. Per-row failures leave
      // the row out of the result map (missing means unknown, never unspent) so one
      // bad row can't poison the sweep or trigger a false claim demote.
      const checkSpent: CheckSpent = async (rows: PaylinkTransaction[]) => {
        const result = new Map<string, boolean>()
        for (const row of rows) {
          try {
            // The creator's own stored link carries the tagging public key the
            // escrow address (and thus the nullifier) was derived from — decode it
            // rather than re-deriving from the tagging secret.
            const params = await refundParamsFromRow(row)
            if (!params || !params.taggingPublicKey) continue
            const spent = await paylinkService.isPaylinkClaimed(
              params.paylinkType as ContractName,
              params.initHash,
              params.secret,
              params.taggingPublicKey,
            )
            result.set(row.txHash, spent)
          } catch (err) {
            logger.warn("[PaylinkClaimReconcilerMount] checkSpent row failed:", row.txHash, err)
          }
        }
        return result
      }

      const reconciler = new PaylinkClaimReconciler({
        checkSpent,
        getActiveAccount: () => accountRef.current?.getAddress()?.toString(),
      })
      activeReconciler = reconciler

      // Hold the canonical toolchain for the whole pass. Checking a flag at the start would
      // let a v4 exit flip the binding mid-reconcile, and VK hashing on the frozen fork fails
      // ("wrong size"). A lease that cannot be acquired means an exit is running; skip and let
      // the next trigger re-run rather than queueing behind it.
      const run = async () => {
        if (!isCanonicalToolchainActive()) return
        await withCanonicalToolchainLease(() => reconciler.reconcile())
      }
      void run()
      const unregisterCatchUp = registerReceiveCatchUp(run, 2)
      const appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
        if (status === "active") void run()
      })

      cleanup = () => {
        unregisterCatchUp()
        appStateSub.remove()
        if (activeReconciler === reconciler) activeReconciler = null
      }
    })()

    return () => {
      disposed = true
      cleanup?.()
    }
  }, [obsidionWallet, obsidionAccount, tokenService])

  return null
}
