import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "../errors"
import { chainSeconds, type ChainClock } from "./chainClock"

export async function latestChainSeconds(node: AztecNode): Promise<number> {
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new WalletError("node.blockUnread", "no L2 block — is the node running?")
  return Number(header.globalVariables.timestamp)
}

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
