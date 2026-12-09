import { describe, expect, it, vi } from "vitest"
import {
  createBackupFunnel,
  createOperations,
  memoryBackend,
  openDatabase,
  startRuntime,
} from "@obsidion/front-core/headless"
import { backupReports } from "../../../src/flows/backupPasskey/backupReports"
import {
  seededRotations,
  signedRecord,
} from "../../../../front-core/test/__test-helpers__/backupRotation"
import { sessions } from "../../../../front-core/test/engine/taskTable"

const telemetry = { event: vi.fn() }
const phases = () => telemetry.event.mock.calls.map(([event, props]) => [event, props.phase])

describe("backupReports", () => {
  it("reports each step a saved attempt reached once read, and the next as it moves", async () => {
    const db = openDatabase(memoryBackend())
    const rotations = seededRotations(db)
    await rotations.put(signedRecord("signed", { updatedAt: 2 }))

    const runtime = sessions(startRuntime)
    const operations = createOperations({ db, now: () => 0 })
    runtime.tasks.push(
      backupReports({ rotations, operations, funnel: createBackupFunnel({ db }), telemetry }),
    )
    runtime.start()
    await expect.poll(phases).toEqual([["backup_rotation_phase", "signed"]])

    await rotations.put(signedRecord("published", { updatedAt: 3 }))
    await expect.poll(phases).toEqual([
      ["backup_rotation_phase", "signed"],
      ["backup_rotation_phase", "published"],
    ])
    runtime.end()
  })
})
