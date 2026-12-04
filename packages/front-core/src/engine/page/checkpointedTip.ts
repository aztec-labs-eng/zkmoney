import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"

/** The newest block an L1 checkpoint holds, on the wallet's node: no reorg of the L2 alone undoes it. */
export type CheckpointedTip = QueryEntry<number>

/**
 * The page's read of its wallet's checkpointed tip. Every `read()` loads it again, since the tip
 * moves with each checkpoint; a read waits for the wallet.
 */
export function checkpointedTip(
  query: QueryFactory,
  wallet: Pick<Service<{ node: Pick<AztecNode, "getBlockNumber"> }>, "ready">,
): CheckpointedTip {
  return query<[], number>("checkpointedTip", {
    load: async (signal) =>
      Number(await (await wallet.ready(signal)).node.getBlockNumber("checkpointed")),
    stale: 0,
  })()
}
