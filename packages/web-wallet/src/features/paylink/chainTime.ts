import { memoryStore, serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

const UNWATCHED = memoryStore<number | undefined>(undefined).readonly

/**
 * Polled chain seconds for a mounted surface while `on`. `undefined` until the first read lands (and
 * while the wallet is not built) — callers withhold time-gated actions rather than falling back to
 * `Date.now()`.
 */
export function usePolledChainSeconds(on = true): number | undefined {
  const { page, wallet } = useSession()
  const built = useStore(wallet, serviceStatus) === "ready"
  return useStore(on && built ? page.chainClock : UNWATCHED)
}
