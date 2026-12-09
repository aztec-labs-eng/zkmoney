import {
  memoryStore,
  rotationView as liveRotationView,
  type BackupRotationRecord,
  type RecordSet,
} from "@obsidion/front-core/headless"
import * as actual from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"
import { backupFixture } from "./backup-passkey"
export * from "@obsidion/front-core/headless"
export * from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"

/**
 * The open fixture's saved attempt, as the Passkeys modal reads it: a saved attempt's screen then
 * stands alone, under no title or key list of the modal's, as in the app.
 */
let fixtureRotations: ReturnType<typeof liveRotationView> | undefined

/** The open fixture's saved attempt, as the bell and the activity feed read the account's records. */
export const rotationView: typeof liveRotationView = (open) => {
  const saved = backupFixture()?.input.saved
  if (!saved || typeof saved !== "object") return liveRotationView(open)
  return (fixtureRotations ??= memoryStore<RecordSet<BackupRotationRecord>>({
    records: [saved],
    loaded: true,
    failed: false,
  }))
}

export const useBackupRotation: typeof actual.useBackupRotation = (session, owner) => {
  const saved = actual.useBackupRotation(session, owner)
  const fixture = backupFixture()
  return fixture?.input.saved !== undefined ? fixture.input.saved : saved
}
