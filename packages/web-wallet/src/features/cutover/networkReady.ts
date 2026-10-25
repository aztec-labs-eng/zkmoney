/**
 * Whether v6 has a proven epoch yet. Until it has, the upgrade and the zk.money withdrawal route
 * wait ("Waiting for network"); the own-wallet route does not. Read from the node's proven block;
 * final once seen.
 */
import { useEffect, useSyncExternalStore } from "react"
import { useAztecContext } from "@obsidion/front-core"
import { createExternalState } from "../../lib/externalState"

const POLL_MS = 30_000

const ready = createExternalState(false)
let polling = false

type ProvenReader = { getBlockNumber: (tag?: "proven") => Promise<number | bigint> }

export async function readNetworkReady(node: ProvenReader): Promise<boolean> {
  if (ready.get()) return true
  const proven = await node.getBlockNumber("proven")
  if (BigInt(proven) >= 1n) ready.set(true)
  return ready.get()
}

function poll(node: ProvenReader) {
  if (polling) return
  polling = true
  const tick = async () => {
    const done = await readNetworkReady(node).catch(() => false)
    if (!done) setTimeout(() => void tick(), POLL_MS)
  }
  void tick()
}

/** True once v6 has proven a block; `undefined` before the first read answers. */
export function useNetworkReady(): boolean {
  const { obsidionWallet } = useAztecContext()
  const node = obsidionWallet?.node as ProvenReader | undefined
  useEffect(() => {
    if (node) poll(node)
  }, [node])
  return useSyncExternalStore(ready.subscribe, ready.get)
}

/** For tests. */
export const __resetNetworkReady = () => {
  ready.set(false)
  polling = false
}
