import {
  stageIdentity,
  type Database,
  type ReadonlyStore,
  type WalletPlatform,
} from "@obsidion/front-core/headless"

export interface SignOutPage {
  config: { profileRollupVersion: string }
  auth: { lockOut(): void }
  database: Database
  device: ReadonlyStore<unknown>
  sessionLock<T>(run: () => Promise<T>): Promise<T>
  platform: Pick<WalletPlatform, "session">
}

export type SignOutOptions = {
  keepPointers?: boolean
  localOnly?: boolean
}

export async function signOut(page: SignOutPage, options: SignOutOptions = {}): Promise<void> {
  const { session } = page.platform
  page.auth.lockOut()
  await page.sessionLock(async () => {
    if (!options.localOnly) await session.clearSessionEverywhere()
    await page.database.write(async (w) => {
      stageIdentity(w, session.activeNamespace(page.device).prefix, null)
      session.stageSignedOutKeys(w, options.keepPointers === true)
    })
  })
}
