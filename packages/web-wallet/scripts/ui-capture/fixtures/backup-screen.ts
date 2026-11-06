import * as actual from "../../../src/features/backupPasskey/backupScreen"
import { backupFixture } from "./backup-passkey"
export * from "../../../src/features/backupPasskey/backupScreen"

/**
 * The host's input under the open fixture; what the fixture leaves out, taps still change. The
 * picked id is marked on the page, so a plan waits for its screen whatever the screen says.
 */
export const selectBackupScreen: typeof actual.selectBackupScreen = (input) => {
  const fixture = backupFixture()
  const screen = actual.selectBackupScreen(fixture ? { ...input, ...fixture.input } : input)
  if (fixture) document.documentElement.dataset.backupScreen = screen.id
  return screen
}
