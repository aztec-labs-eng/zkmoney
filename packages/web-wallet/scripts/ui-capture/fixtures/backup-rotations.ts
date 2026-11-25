import * as actual from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"
import { backupFixture } from "./backup-passkey"
export * from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"

/**
 * The open fixture's saved attempt, as the Passkeys modal reads it: a saved attempt's screen then
 * stands alone, under no title or key list of the modal's, as in the app.
 */
export const useBackupRotation: typeof actual.useBackupRotation = (session, owner) => {
  const saved = actual.useBackupRotation(session, owner)
  const fixture = backupFixture()
  return fixture?.input.saved !== undefined ? fixture.input.saved : saved
}
