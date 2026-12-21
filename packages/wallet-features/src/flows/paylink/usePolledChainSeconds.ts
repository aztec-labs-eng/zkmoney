import { useState } from "react"
import {
  chainSeconds,
  memoryStore,
  type ChainClock,
  type ChainTime,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** What the hook reads of the front's page: the chain seconds it polls. */
type ChainClockPage = { chainClock: ChainClock }

/** A clock no surface watches, built per mount. */
const unwatched = () => memoryStore<ChainTime | undefined>(undefined).readonly

/**
 * Polled chain seconds for a mounted surface while `on`. `undefined` until the first read lands (and
 * while the wallet is not built) — callers withhold time-gated actions rather than falling back to
 * `Date.now()`.
 */
export function usePolledChainSeconds(
  session: { page: ChainClockPage },
  on = true,
): number | undefined {
  const [idle] = useState(unwatched)
  return useStore(on ? session.page.chainClock : idle, chainSeconds)
}
