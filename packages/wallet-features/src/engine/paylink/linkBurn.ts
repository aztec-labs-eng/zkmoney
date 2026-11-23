import { runOperation, type OperationHandle } from "@obsidion/wallet-features/operations/operations"
import { isFlowCancelled } from "../operations/flowCancelled"
import type { Session } from "@obsidion/front-core"
import { linkIdentity } from "@obsidion/wallet-features/engine/paylink/linkIdentity"

/** A link's burn to L1 under the link's one operation: a second burn of the link is refused. */
export function runLinkBurn<T>(
  session: Pick<Session, "operations" | "page">,
  fragment: string,
  summary: string,
  run: (op: OperationHandle) => Promise<T>,
): Promise<T> {
  const operationId = `paylink-claim-l1:${linkIdentity(fragment)}`
  return runOperation(
    session,
    isFlowCancelled,
    { operationId, flow: "paylink-claim-l1", summary },
    run,
  )
}
