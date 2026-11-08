/**
 * Whether this version's network has proven a checkpoint. Until it has, the upgrade and the zk.money
 * withdrawal wait ("Waiting for network"); the own-wallet route does not. Final once seen.
 */
import type { Pace } from "@obsidion/core/cadence"
import { useEffect, useSyncExternalStore } from "react"
import { useResource } from "@obsidion/front-core"
import { createExternalState } from "../../lib/externalState"
import { useSession } from "../../session/session"

const POLL_MS = 30_000

// eslint-disable-next-line local/legacy-read, no-restricted-syntax -- ZKM-1625 ZKM-1914
const ready = createExternalState(false)
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let polling = false

type ProvenReader = { getCheckpointNumber: (tag: "proven") => Promise<number | bigint> }

export async function readNetworkReady(node: ProvenReader): Promise<boolean> {
  if (ready.get()) return true
  if (BigInt(await node.getCheckpointNumber("proven")) >= 1n) ready.set(true)
  return ready.get()
}

function poll(node: ProvenReader, pace: Pick<Pace, "after">) {
  if (polling) return
  polling = true
  const tick = async () => {
    const done = await readNetworkReady(node).catch(() => false)
    // eslint-disable-next-line local/timer-in-view -- ZKM-1625
    if (!done) pace.after(POLL_MS, () => void tick())
  }
  void tick()
}

/** True once the network has proven a checkpoint. */
export function useNetworkReady(): boolean {
  const { wallet, page } = useSession()
  const { pace } = page
  const node = useResource(wallet)?.node as ProvenReader | undefined
  // eslint-disable-next-line local/effect-hook -- ZKM-1625
  useEffect(() => {
    if (node) poll(node, pace)
  }, [node, pace])
  return useSyncExternalStore(ready.subscribe, ready.get)
}
