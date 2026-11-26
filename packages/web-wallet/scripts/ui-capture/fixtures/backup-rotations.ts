import * as actual from "@obsidion/front-core"
import { backupFixture } from "./backup-passkey"
export * from "@obsidion/front-core"

let fixtureRotations: ReturnType<typeof actual.rotationView> | undefined

/**
 * The account's rotations under the open fixture: its saved attempt alone, as the Passkeys sheet,
 * Settings, the bell and the activity feed read it.
 */
export const rotationView: typeof actual.rotationView = (open) => {
  const saved = backupFixture()?.input.saved
  if (!saved || typeof saved !== "object") return actual.rotationView(open)
  return (fixtureRotations ??= actual.memoryStore<actual.RecordSet<actual.BackupRotationRecord>>({
    records: [saved],
    loaded: true,
    failed: false,
  }).readonly)
}
