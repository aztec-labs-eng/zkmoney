/**
 * PaylinkClaimReconcilerMount — side-effect-only component that runs creator-side
 * paylink upkeep: the rescan that rebuilds sent paylink rows this device never
 * had from the account's own funding `Transfer` copies, then claim detection.
 *
 * It constructs a generation-correct `PaylinkService` and hands front-core's
 * `PaylinkClaimReconciler` the shared `checkSpentViaPaylinkService` sweep. The
 * reconciler owns row selection, claim-vs-refund classification, the monotonic
 * `isClaimed` write, and the `paylinkClaimed` event.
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
  TransactionStorage,
  checkSpentViaPaylinkService,
  createTransferEventSource,
  getPaylinkServiceFactory,
  rebuildPaylinks,
  useAccountContext,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"
import { PaylinkService, ContractService } from "@obsidion/sdk"

import { registerReceiveCatchUp } from "../receiveCatchUp"
import { asyncStorageAdapter } from "@/platform/adapters/AsyncStorageAdapter"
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
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { obsidionWallet } = useAztecContext()

  const accountRef = useRef(obsidionAccount)
  useEffect(() => {
    accountRef.current = obsidionAccount
  }, [obsidionAccount])

  useEffect(() => {
    if (!obsidionWallet || !obsidionAccount || !tokenService) return

    const controller = new AbortController()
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

      const reconciler = new PaylinkClaimReconciler({
        checkSpent: checkSpentViaPaylinkService(paylinkService),
        getActiveAccount: () => accountRef.current?.getAddress()?.toString(),
      })
      activeReconciler = reconciler

      // Hold the canonical toolchain for the whole pass. Checking a flag at the start would
      // let a v4 exit flip the binding mid-reconcile, and VK hashing on the frozen fork fails
      // ("wrong size"). A lease that cannot be acquired means an exit is running; skip and let
      // the next trigger re-run rather than queueing behind it.
      const accountAddress = obsidionAccount.getAddress().toString()
      const rescan = async () => {
        if (controller.signal.aborted) return
        // Cached once the account is unlocked; a locked wallet skips this pass.
        const masterSecret = await getSecretKey()
        if (!masterSecret || controller.signal.aborted) return
        const [token, nodeInfo] = await Promise.all([
          tokenService.fetchTokenInformation(),
          obsidionWallet.node.getNodeInfo(),
        ])
        await rebuildPaylinks({
          source: createTransferEventSource({
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress,
          }),
          accountAddress,
          masterSecret,
          networkId: nodeInfo.l1ContractAddresses.rollupAddress.toString(),
          signal: controller.signal,
          paylinkService,
          linkFor: (params) => paylinkService.generatePaymentLink(params),
          store: TransactionStorage.get(),
          storage: asyncStorageAdapter,
          token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
        })
      }
      const run = async () => {
        if (controller.signal.aborted || !isCanonicalToolchainActive()) return
        await withCanonicalToolchainLease(async () => {
          await rescan().catch((err) =>
            logger.warn("[PaylinkClaimReconcilerMount] paylink rescan failed:", err),
          )
          if (!controller.signal.aborted) await reconciler.reconcile()
        })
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
      controller.abort()
      disposed = true
      cleanup?.()
    }
  }, [obsidionWallet, obsidionAccount, tokenService])

  return null
}
