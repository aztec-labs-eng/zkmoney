import {
  runOperation,
  type FlowCancelled,
  type OperationHandle,
  type RunSession,
} from "../../operations/operations"
import { linkIdentity } from "./linkIdentity"

export function runLinkBurn<T>(
  session: RunSession,
  cancelled: FlowCancelled,
  fragment: string,
  summary: string,
  run: (op: OperationHandle) => Promise<T>,
): Promise<T> {
  const operationId = `paylink-claim-l1:${linkIdentity(fragment)}`
  return runOperation(session, cancelled, { operationId, flow: "paylink-claim-l1", summary }, run)
}
