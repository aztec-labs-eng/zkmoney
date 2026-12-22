import * as actual from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { backupFixture, CAPTURE_NOW } from "./backup-passkey"
export * from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"

export const selectBackupScreen: typeof actual.selectBackupScreen = (input) => {
  const fixture = backupFixture()
  if (!fixture) return actual.selectBackupScreen(input)
  const screen = actual.selectBackupScreen({ ...input, now: CAPTURE_NOW, ...fixture.input })
  const read = typeof input.keys === "object" ? "keys" : input.keys ?? "loading"
  if (read === (typeof fixture.keys === "object" ? "keys" : fixture.keys))
    document.documentElement.dataset.backupScreen = screen.id
  return screen
}

export const selectSheetClose: typeof actual.selectSheetClose = (saved, operations, drive) =>
  actual.selectSheetClose(saved, operations, backupFixture()?.input.drive ?? drive)
