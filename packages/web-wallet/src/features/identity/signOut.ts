import type {
  Database,
  Namespace,
  ReadonlyStore,
  stageIdentity,
} from "@obsidion/front-core/headless"

type Write = Parameters<typeof stageIdentity>[0]

/** What a sign-out runs of front-core, and of the front's own session storage. */
export interface SignOutDeps {
  stageIdentity: typeof stageIdentity
  /** The namespace the device's pointers name: where the session's identity is saved. */
  activeNamespace(device: ReadonlyStore<unknown>): Namespace
  /** Removes the session from every other rollup's database, and any copy an older build left. */
  clearSessionEverywhere(rollupVersion: string): Promise<void>
  /** Stages the device's session as signed out: the cached key alone when the pointers stay. */
  stageSignedOutKeys(w: Write, keepPointers: boolean): void
}

/** The page's auth service, database, device keys and session lock: the session a sign-out ends. */
export interface SignOutPage {
  config: { profileRollupVersion: string }
  auth: { lockOut(): void }
  database: Database
  device: ReadonlyStore<unknown>
  sessionLock<T>(run: () => Promise<T>): Promise<T>
  identityDeps: SignOutDeps
}

export type SignOutOptions = {
  keepPointers?: boolean
  /** Leave other rollups' sessions alone: for a sign-out the user did not ask for. */
  localOnly?: boolean
}

/**
 * The destructive half of signing out, with no navigation. The in-memory key and the retired
 * session go at once, with a fence that keeps any cache from restoring the key until the next
 * commit. Then, under the session lock a sign-in's commit also takes, the session tuple leaves every
 * other rollup's database and any copy an older build left in `localStorage`, and the committed
 * account's identity, this rollup's cached key and its pointers go as one transaction. It resolves
 * once everything is saved, so callers that navigate await it. The passkey and the on-chain claim
 * survive. The onboarding wizard keeps the pointers, because its pending registration record lives
 * under them.
 */
export async function signOut(page: SignOutPage, options: SignOutOptions = {}): Promise<void> {
  const deps = page.identityDeps
  page.auth.lockOut()
  await page.sessionLock(async () => {
    if (!options.localOnly) await deps.clearSessionEverywhere(page.config.profileRollupVersion)
    await page.database.write(async (w) => {
      deps.stageIdentity(w, deps.activeNamespace(page.device).prefix, null)
      deps.stageSignedOutKeys(w, options.keepPointers === true)
    })
  })
}
