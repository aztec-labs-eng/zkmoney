import type { QueryEntry, QueryFactory } from "@obsidion/front-core"

const POLL_MS = 30_000

type ProvenReader = { getCheckpointNumber: (tag: "proven") => Promise<number | bigint> }

/** A node's readiness, read every 30 s while subscribed until it holds. */
export type NetworkReady = (node: ProvenReader) => QueryEntry<boolean>

/** The page's readiness, one entry per node. */
export function networkReadiness(query: QueryFactory): NetworkReady {
  const entries = new WeakMap<ProvenReader, QueryEntry<boolean>>()
  return (node) => {
    let entry = entries.get(node)
    if (!entry)
      entries.set(
        node,
        (entry = query("networkReady", {
          load: async () => BigInt(await node.getCheckpointNumber("proven")) >= 1n,
          poll: POLL_MS,
          final: (ready) => ready,
        })()),
      )
    return entry
  }
}
