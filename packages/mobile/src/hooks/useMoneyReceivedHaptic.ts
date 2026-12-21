import type { EngineActivity } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { AppState } from "react-native"
import { useHaptic } from "@obsidion/mobile-ds"
import { arrivalsAfter, returnsFromBackground, type Arrivals } from "../logic/activity/activity"

/**
 * Plays success once for each batch of money received, and only while Wallet shows (`open`). Wallet
 * starts watching when the account's activity first lists, and again each time the app comes back
 * from the background, so money that arrived while the person was away plays nothing.
 */
export function useMoneyReceivedHaptic(activity: EngineActivity | undefined, open: boolean) {
  const [since, setSince] = useState(Date.now)
  const listed = !!activity?.complete
  useEffect(() => {
    if (listed) setSince(Date.now())
  }, [listed])
  useEffect(() => {
    const returned = returnsFromBackground(AppState.currentState)
    const listener = AppState.addEventListener("change", (state) => {
      if (returned(state)) setSince(Date.now())
    })
    return () => listener.remove()
  }, [])
  const [arrivals, setArrivals] = useState<Arrivals>({ batches: 0 })
  const next = arrivalsAfter(arrivals, activity, since)
  if (next !== arrivals) setArrivals(next)
  useHaptic(next.batches ? String(next.batches) : undefined, open ? "success" : undefined)
}
