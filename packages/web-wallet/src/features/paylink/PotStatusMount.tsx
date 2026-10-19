/**
 * Reads every pot this wallet holds from the chain on a slow cadence and records the view, so the
 * bell learns of a contribution or the payout while the pot screen is closed. On the way it sends
 * this wallet's join attestation where it is missing and pushes any payout credits left behind. A
 * pot seen ended with nothing left to push is left alone.
 */
import { useEffect } from "react"
import { PotStatusStore, potStatusSnapshot } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { knownPotContexts } from "./potRoster"
import {
  decodeSplitFragment,
  potHasCreditsToPush,
  pushPotCredits,
  splitLinkStatus,
  syncPotJoin,
} from "./splitLink"
import { usePaylinkDeps } from "./usePaylinkDeps"

export const POT_STATUS_POLL_MS = 60_000
/** Seconds past the refund date before slots are pushed, so the chain's clock has passed it. */
const REFUND_DATE_MARGIN_S = 300n

export function PotStatusMount() {
  const deps = usePaylinkDeps()
  useEffect(() => {
    if (!deps || !getConfig().splitLinksEnabled) return
    let stopped = false
    const store = PotStatusStore.get(webStorage)
    const tick = async () => {
      for (const pot of await knownPotContexts(accountLocalStorage)) {
        if (stopped) return
        try {
          const seen = await store.get(pot.potAddress)
          if (seen?.settled && seen.pendingPayouts.length === 0) continue
          void syncPotJoin(deps, pot.fragment).catch(() => undefined)
          const { status } = await splitLinkStatus(deps, pot.fragment)
          await store.put(pot.potAddress, potStatusSnapshot(pot, status))
          const now = BigInt(Math.floor(Date.now() / 1000)) - REFUND_DATE_MARGIN_S
          if (potHasCreditsToPush(status, now, decodeSplitFragment(pot.fragment).potGoal)) {
            void pushPotCredits(deps, pot.fragment, { afterRefundDate: !status.ended }).catch(
              (err) => console.warn(`[pots] payout push failed for ${pot.potAddress}`, err),
            )
          }
        } catch (err) {
          console.warn(`[pots] status read failed for ${pot.potAddress}`, err)
        }
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), POT_STATUS_POLL_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [deps])
  return null
}
