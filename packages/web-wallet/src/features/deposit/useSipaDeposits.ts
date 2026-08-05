import { useCallback, useEffect, useRef, useState } from "react"
import { useAssetContext, useAztecContext } from "@obsidion/front-core"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { fireEvent } from "../../lib/analytics"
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
 * Records that just reached the terminal `claimed` phase (balance-visible), against `seen` —
 * which it mutates, so each claim reports exactly once. Seed `seen` with the already-claimed
 * records at mount or history re-fires. Addresses stay in-memory dedup keys; only durations
 * are ever emitted.
 */
export function newlyClaimedRecords(
  records: SIPADepositRecord[],
  seen: Set<string>,
): SIPADepositRecord[] {
  const fresh: SIPADepositRecord[] = []
  for (const r of records) {
    if (r.phase !== "claimed" || seen.has(r.sipaAddress)) continue
    seen.add(r.sipaAddress)
    fresh.push(r)
  }
  return fresh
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

  // Seeded with history at first render so only claims that land during this mount emit.
  const claimedSeen = useRef<Set<string> | null>(null)
  claimedSeen.current ??= new Set(
    gateway
      .records()
      .filter((r) => r.phase === "claimed")
      .map((r) => r.sipaAddress),
  )

  useEffect(
    () =>
      gateway.subscribe((next) => {
        setRecords(next)
        for (const r of newlyClaimedRecords(next, claimedSeen.current!)) {
          fireEvent("deposit_swept", {
            duration_ms: r.endTime !== undefined ? r.endTime - r.startTime : undefined,
          })
        }
      }),
    [gateway],
  )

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

  return { records, syncing, refresh }
}
