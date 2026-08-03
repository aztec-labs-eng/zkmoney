import { useCallback, useEffect, useState } from "react"
import { useAssetContext, useAztecContext } from "@obsidion/front-core"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { accountSetupPending } from "../onboarding/accountSetup"
import { getSipaDepositGateway } from "./sipaGateway"

/** Poll cadence while a deposit is in flight. */
const SYNC_INTERVAL_MS = 12_000
/** Cadence once every known SIPA is settled or long-idle (`SipaDepositSyncResult.active === 0`). */
const IDLE_SYNC_INTERVAL_MS = 60_000

export interface SipaDepositsState {
  records: SIPADepositRecord[]
  syncing: boolean
  /** Force a discovery/claim pass now. */
  refresh: () => void
}

/**
 * Drives the browser SIPA deposit loop: discovery (once) + a claim sync pass
 * on an interval. Balance is NOT read here — a claim credits the shared asset
 * layer, so this hook triggers front-core's `loadAssets` and `useBalance`
 * renders the result. Sync is a no-op while the wallet is locked (the claim
 * path needs the unlocked key), so a refreshed session starts crediting
 * deposits as soon as it unlocks.
 */
export function useSipaDeposits(): SipaDepositsState {
  const { obsidionWallet } = useAztecContext()
  const { tokenService, loadAssets } = useAssetContext()
  const gateway = getSipaDepositGateway()

  const [records, setRecords] = useState<SIPADepositRecord[]>(() => gateway.records())
  const [syncing, setSyncing] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => gateway.subscribe(setRecords), [gateway])

  useEffect(() => {
    if (!obsidionWallet || !tokenService) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>

    const runOnce = async () => {
      setSyncing(true)
      // Fast unless a pass reports nothing in flight. A locked or failed pass reports
      // nothing at all, so it stays fast.
      let nextDelay = SYNC_INTERVAL_MS
      try {
        if (accountSetupPending()) {
          // A claim would self-initialize the account and burn the single-use
          // ClaimFPC witness; deposits stay pending until a user-initiated flow
          // runs the sponsored setup (ensureAccountReady).
          console.debug("[sipaDeposits] account setup pending — sync deferred")
          return
        }
        const result = await gateway.sync(obsidionWallet, tokenService)
        // Locked sessions return null; a healthy tick logs its counts so
        // silence always means "not running", never "ran and found nothing".
        if (result) console.debug("[sipaDeposits] sync:", result)
        if (result && result.active === 0) nextDelay = IDLE_SYNC_INTERVAL_MS
        // A claim (or a reconciled crash-claim) changed the balance — refresh
        // the shared asset layer that useBalance renders from, scoped to the
        // token row (same shape as useAsset's own post-tx refresh; a bare
        // loadAssets() reads TokenStorage, which web never populates).
        if (result && result.claimed + result.reconciled > 0) {
          const token = await tokenService.fetchTokenInformation()
          await loadAssets({
            bypassLoadingCheck: true,
            tokensToUpdateBalance: [
              {
                address: token.address,
                symbol: token.symbol,
                decimals: token.decimals,
                name: token.name,
              },
            ],
          })
        }
      } catch (e) {
        console.warn("[sipaDeposits] sync failed (will retry):", e)
        nextDelay = SYNC_INTERVAL_MS
      } finally {
        if (!cancelled) {
          setSyncing(false)
          timer = setTimeout(runOnce, nextDelay)
        }
      }
    }
    runOnce()

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // `tick` re-arms the loop immediately on a manual refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadAssets is not identity-stable; the loop keys on wallet/tokenService/tick
  }, [gateway, obsidionWallet, tokenService, tick])

  const refresh = useCallback(() => setTick((t) => t + 1), [])

  return { records, syncing, refresh }
}
