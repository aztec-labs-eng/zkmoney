import { memoryStore, openDatabase } from "@obsidion/front-core"
import type { Page } from "../../src/app/sessionDeps"
import { WebAlphaAuthService } from "../../src/platform/auth/WebAlphaAuthService"
import { deviceState, writeDeviceKeys } from "../../src/platform/storage/deviceKeys"
import { opfsBackend } from "../../src/platform/storage/walletStorage"

/** A visible page over the test's wallet database, with `auth` in place of its own service. */
export function testPage(auth?: unknown): Page {
  const database = openDatabase(opfsBackend)
  return {
    database,
    auth: (auth as WebAlphaAuthService) ?? new WebAlphaAuthService({ database, rpId: "localhost" }),
    visible: memoryStore(true).readonly,
    device: deviceState(database),
  }
}

/** Saves device keys through the page's database. */
export const seedDeviceKeys = (values: Parameters<typeof writeDeviceKeys>[1]) =>
  writeDeviceKeys(testPage().database, values)
