import type { QueryEntry, QueryFactory, Service } from "@obsidion/front-core/headless"

const POLL_MS = 30_000

type ProvenReader = { getCheckpointNumber: (tag: "proven") => Promise<number | bigint> }

export type NetworkReady = QueryEntry<boolean>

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
