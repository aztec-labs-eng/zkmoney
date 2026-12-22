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

let fixtureRotations: ReturnType<typeof liveRotationView> | undefined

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
