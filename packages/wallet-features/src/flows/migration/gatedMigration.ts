import {
  runBackgroundOperation,
  runListedOperation,
  type OperationInput,
} from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import type { MigrationSendGate } from "@obsidion/sdk"
import type { Page, Session } from "@obsidion/front-core/headless"
import { runMigrationQueue, type MigrationQueueJob } from "./runMigrationQueue"

type GatedSession = Pick<Session, "operations"> & {
  page: Pick<Page, "prover" | "now" | "platform">
}

export const backgroundSend =
  (session: GatedSession): MigrationSendGate =>
  (step) =>
    runBackgroundOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId: `migration_${crypto.randomUUID()}`, flow: "migration", summary: "Upgrade" },
      (op) => step(op.operationId, op.sent),
    )

export function runGatedMigrationQueue<T extends MigrationQueueJob>(
  session: GatedSession,
  operation: OperationInput,
  jobs: T[],
  options: Omit<Parameters<typeof runMigrationQueue<T>>[1], "prepare" | "exclusive"> & {
    onEnd?(sent: boolean): void
  },
): Promise<boolean> {
  return runListedOperation(session, flowCancelled(session.page.platform), operation, async () => {
    const sent = await runMigrationQueue(jobs, {
      ...options,
      prepare: (flow) => session.page.prover.runUserFlow(flow),
      exclusive: backgroundSend(session),
    })
    options.onEnd?.(sent)
    return sent
  })
}
