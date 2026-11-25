import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ReadonlyStore } from "../store/store"

/**
 * Unix seconds at the L2 tip. Paylink `from_claimable` / `until_claimable` are chain timestamps;
 * the sandbox clock and `Date.now()` routinely diverge (no ticker, per-block slot warp), so UI
 * gates must not use the wall clock.
 */
export async function latestChainSeconds(node: AztecNode): Promise<number> {
  const header = (await node.getBlockData("latest"))?.header
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!header) throw new Error("no L2 block — is the node running?")
  return Number(header.globalVariables.timestamp)
}

/** Calls `notify` with the clock's seconds once read, and with each change. */
export function subscribeToChainSeconds(
  clock: ReadonlyStore<number | undefined>,
  notify: (seconds: number) => void,
): () => void {
  const tell = () => {
    const now = clock.get()
    if (now !== undefined) notify(now)
  }
  const off = clock.subscribe(tell)
  tell()
  return off
}
