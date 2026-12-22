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
