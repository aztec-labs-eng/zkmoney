import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "../errors"
import { chainSeconds, type ChainClock } from "./chainClock"

/**
 * Unix seconds at the L2 tip. Paylink `from_claimable` / `until_claimable` are chain timestamps;
 * the sandbox clock and `Date.now()` routinely diverge (no ticker, per-block slot warp), so UI
 * gates must not use the wall clock.
 */
export async function latestChainSeconds(node: AztecNode): Promise<number> {
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new WalletError("node.blockUnread", "no L2 block — is the node running?")
  return Number(header.globalVariables.timestamp)
}

/** Calls `notify` with the clock's seconds once read, and with each change. */
export function subscribeToChainSeconds(
  clock: ChainClock,
  notify: (seconds: number) => void,
): () => void {
  const tell = () => {
    const seconds = chainSeconds(clock.get())
    if (seconds !== undefined) notify(seconds)
  }
  const off = clock.subscribe(tell)
  tell()
  return off
}
