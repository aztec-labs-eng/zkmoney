import { useState } from "react"
import {
  chainSeconds,
  memoryStore,
  serviceStatus,
  type ChainClock,
  type ChainTime,
  type Session,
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
  session: Pick<Session, "page" | "wallet"> & { page: ChainClockPage },
  on = true,
): number | undefined {
  const { page, wallet } = session
  const [idle] = useState(unwatched)
  const built = useStore(wallet, serviceStatus) === "ready"
  return useStore(on && built ? page.chainClock : idle, chainSeconds)
}
