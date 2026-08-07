import { useCallback, useEffect, useMemo, useState } from "react"
import {
  SIPADepositStore,
  useAssetContext,
  useAztecContext,
  useCachedRecords,
} from "@obsidion/front-core"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getSipaDepositGateway } from "./sipaGateway"

/** Poll cadence while a deposit is in flight. */
const SYNC_INTERVAL_MS = 12_000
/** Cadence once every known SIPA is settled or long-idle (`SipaDepositSyncResult.active === 0`). */
const IDLE_SYNC_INTERVAL_MS = 60_000

export interface SipaDepositsState {
  records: SIPADepositRecord[]
  /** True once the last-known records were read back from storage. */
  hydrated: boolean
  syncing: boolean
  /** Force a discovery/claim pass now. */
  refresh: () => void
}

/**
 * Drives the browser SIPA deposit loop: discovery (once) + a claim sync pass
 * on an interval. Records render cache-first — the persisted store hydrates
 * immediately and the sync pass overwrites it as fresh chain state lands.
 * Balance is NOT read here — a claim credits the shared asset layer, so this
 * hook triggers front-core's `loadAssets` and `useBalance` renders the result.
 * Sync is a no-op while the wallet is locked (the claim path needs the
 * unlocked key), so a refreshed session starts crediting deposits as soon as
 * it unlocks.
 */
export function useSipaDeposits(): SipaDepositsState {
  const { obsidionWallet } = useAztecContext()
  const { tokenService, loadAssets } = useAssetContext()
  const gateway = getSipaDepositGateway()

  const store = useMemo(() => SIPADepositStore.get(new WebStorageAdapter()), [])
  const { records, hydrated } = useCachedRecords(store)
  const [syncing, setSyncing] = useState(false)
  const [tick, setTick] = useState(0)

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

  return { records, hydrated, syncing, refresh }
}
