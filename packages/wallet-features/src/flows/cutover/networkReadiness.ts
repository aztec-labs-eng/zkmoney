import type { QueryEntry, QueryFactory, Service } from "@obsidion/front-core/headless"

const POLL_MS = 30_000

type ProvenReader = { getCheckpointNumber: (tag: "proven") => Promise<number | bigint> }

/** Whether the network has proven a checkpoint, read every 30 s while subscribed until it holds. */
export type NetworkReady = QueryEntry<boolean>

/** The page's readiness, read off its wallet's node once the wallet is built. */
export function networkReadiness(
  query: QueryFactory,
  wallet: Service<{ node: ProvenReader }>,
): NetworkReady {
  const needs = { wallet }
  return query<[], boolean, typeof needs>("networkReady", {
    needs,
    load: async (_signal, { wallet }) =>
      BigInt(await wallet.node.getCheckpointNumber("proven")) >= 1n,
    poll: POLL_MS,
    final: (ready) => ready,
  })()
}
