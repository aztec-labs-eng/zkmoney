/**
 * Reads every pot this wallet holds from the chain on a slow cadence and records the view, so the
 * bell learns of a contribution, the payout or the expiry while the pot screen is closed. A pot
 * seen settled is left alone: nothing more happens to its slots.
 */
import { useEffect } from "react"
import { PotStatusStore, potStatusSnapshot } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { knownPotContexts } from "./potRoster"
import { splitLinkStatus } from "./splitLink"
import { usePaylinkDeps } from "./usePaylinkDeps"

export const POT_STATUS_POLL_MS = 60_000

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
          if ((await store.get(pot.potAddress))?.settled) continue
          const { status } = await splitLinkStatus(deps, pot.fragment)
          await store.put(pot.potAddress, potStatusSnapshot(pot, status))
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
