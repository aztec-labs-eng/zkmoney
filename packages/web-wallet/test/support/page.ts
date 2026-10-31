import { memoryStore, openDatabase } from "@obsidion/front-core"
import { pageOf, type Page } from "../../src/app/sessionDeps"
import { WebAlphaAuthService } from "../../src/platform/auth/WebAlphaAuthService"
import { opfsBackend } from "../../src/platform/storage/walletStorage"

/** A visible page over the test's wallet database, with `auth` in place of its own service. */
export function testPage(auth?: unknown): Page {
  const database = openDatabase(opfsBackend)
  return pageOf(
    database,
    (auth as WebAlphaAuthService | undefined) ??
      new WebAlphaAuthService({ database, rpId: "localhost" }),
    memoryStore(true).readonly,
  )
}
