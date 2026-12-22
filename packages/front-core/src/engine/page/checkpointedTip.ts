import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"

export type CheckpointedTip = QueryEntry<number>

export function checkpointedTip(
  query: QueryFactory,
  wallet: Service<{ node: Pick<AztecNode, "getBlockNumber"> }>,
): CheckpointedTip {
  const needs = { wallet }
  return query<[], number, typeof needs>("checkpointedTip", {
    needs,
    load: async (_signal, { wallet }) => Number(await wallet.node.getBlockNumber("checkpointed")),
    stale: 0,
  })()
}
