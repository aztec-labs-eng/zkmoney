import { act } from "react"
import { runOperation, type OperationFlow } from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { testSession } from "./operations"

let nextId = 0

export function asOperation<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  flow: OperationFlow = "send",
): (...args: A) => Promise<R> {
  return (...args) =>
    runOperation(
      testSession(),
      flowCancelled(testSession().page.platform),
      { operationId: `op-test-${++nextId}`, flow, summary: "$25 to @alice" },
      () => fn(...args),
    )
}

export async function endSigningAndHandOff(): Promise<void> {
  await act(async () => testSession().page.prover.signing.end())
}
