import { memoryStore, type BackupRotationRecord, type RecordSet } from "@obsidion/front-core"
import * as actual from "../../../src/features/backupPasskey/backupRotations"
import { backupFixture } from "./backup-passkey"
export * from "../../../src/features/backupPasskey/backupRotations"

/**
 * The open fixture's saved attempt, as the Passkeys modal reads it: a saved attempt's screen then
 * stands alone, under no title or key list of the modal's, as in the app.
 */
let fixtureRotations: ReturnType<typeof actual.rotationView> | undefined

/** The open fixture's saved attempt, as the bell and the activity feed read the account's records. */
export const rotationView: typeof actual.rotationView = (open) => {
  const saved = backupFixture()?.input.saved
  if (!saved || typeof saved !== "object") return actual.rotationView(open)
  return (fixtureRotations ??= memoryStore<RecordSet<BackupRotationRecord>>({
    records: [saved],
    loaded: true,
    failed: false,
  }))
}

export const useBackupRotation: typeof actual.useBackupRotation = (owner) => {
  const saved = actual.useBackupRotation(owner)
  const fixture = backupFixture()
  return fixture?.input.saved !== undefined ? fixture.input.saved : saved
}
