import { useEffect, useState } from "react"
import type { AztecNode } from "@aztec/aztec.js/node"

/** Chain timestamps move per block, not per wall-clock second — poll the tip so time gates stay honest. */
export const CHAIN_POLL_MS = 1000

/**
 * Unix seconds at the L2 tip. Paylink `from_claimable` / `until_claimable` are chain timestamps;
 * the sandbox clock and `Date.now()` routinely diverge (no ticker, per-block slot warp), so UI
 * gates must not use the wall clock.
 */
export async function latestChainSeconds(node: AztecNode): Promise<number> {
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new Error("no L2 block — is the node running?")
  return Number(header.globalVariables.timestamp)
}

/**
 * Polled chain seconds for a mounted surface. `undefined` until the first read lands (and while
 * `node` is absent) — callers withhold time-gated actions rather than falling back to `Date.now()`.
 */
export function usePolledChainSeconds(node: AztecNode | undefined): number | undefined {
  const [chainNow, setChainNow] = useState<number>()
  useEffect(() => {
    if (!node) return
    let cancelled = false
    const tick = () =>
      void latestChainSeconds(node)
        .then((ts) => !cancelled && setChainNow(ts))
        .catch(() => {})
    tick()
    const id = setInterval(tick, CHAIN_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [node])
  return chainNow
}
