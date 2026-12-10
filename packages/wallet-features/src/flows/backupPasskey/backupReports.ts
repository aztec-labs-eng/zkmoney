/** The analytics a session owes from its backup passkey attempts: each step they reach. */
import {
  operationIndex,
  task,
  type BackupFunnel,
  type BackupRotations,
  type Operations,
  type PlatformTelemetry,
  type Task,
} from "@obsidion/front-core/headless"
import { reportBackupFunnel } from "./backupFunnel"

/**
 * Reports each time the attempts or the Operations their fundings name change, once both are read.
 * Each step is reported once, on durable state, so a report again finds nothing new, and a step
 * reached while the sheet was closed or the tab away is reported on the next change.
 */
export function backupReports({
  rotations,
  operations,
  funnel,
  telemetry,
}: {
  rotations: Pick<BackupRotations, "view">
  operations: Pick<Operations, "view">
  funnel: BackupFunnel
  telemetry: Pick<PlatformTelemetry, "event">
}): Task {
  return task("backupReports", {
    needs: {},
    on: { view: rotations.view, ops: operations.view },
    every: "once",
    run: async ({ view: { records, loaded, failed }, ops }) => {
      if (!loaded || failed || !ops.loaded || ops.failed) return
      await reportBackupFunnel(telemetry, records, funnel, operationIndex(ops.records))
    },
  })
}
