/**
 * The page's current Session, handed down by `useSession`: it opens a namespace's session through
 * front-core's `openSession`. A page serves one account: another account's sign-in reloads the page
 * (`reloadIfSessionSwitched`), so nothing here follows an account change. A page with no account,
 * such as a link's visitor, runs on the anonymous namespace until its first sign-in replaces it; its
 * views and their watchers start only once something reads them.
 */
import {
  WalletError,
  createAccountRecord,
  memoryStore,
  openSession,
  type AccountRecord,
  type Namespace,
  type ReadonlyStore,
  type Session,
  type SessionDeps,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { CommitSecretInput, ObsidionAccount } from "@obsidion/sdk"
import { useEffect } from "react"
import type { DeviceState } from "../platform/storage/deviceKeys"
import { WEB_STORAGE_PREFIX } from "../platform/storage/storageKeys"

export const namespaceOf = (id: string | null): Namespace => ({
  id,
  prefix: WEB_STORAGE_PREFIX + (id ? `${id}.` : ""),
})

/** The committed account's namespace, or the anonymous one when there is none. */
export const activeNamespace = (device: ReadonlyStore<DeviceState>): Namespace =>
  namespaceOf(device.get().storageId)

/** The deps of this page's session for a namespace: `app/sessionDeps.ts` builds them. */
export type PageSessionDeps = (namespace: Namespace, handoff?: ObsidionAccount) => SessionDeps

/** The page's one way to change sessions; `app/sessionDeps.ts` builds it over the page's deps. */
export interface PageSessions {
  switchTo(namespace: Namespace, handoff?: ObsidionAccount): Session
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const current = memoryStore<Session | null>(null)
/** The first account this page served: no other account's stores open before it reloads. */
// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
let pageAccount: string | undefined

/** The open session: null before boot opens one and once sign-out closes it. */
export const openedSession: ReadonlyStore<Session | null> = current.readonly

/** Whether the committed account is not the one this page served, so the page must reload. */
export function servesAnotherAccount(device: ReadonlyStore<DeviceState>): boolean {
  const id = device.get().storageId
  return id !== null && pageAccount !== undefined && id !== pageAccount
}

/** The session a switch makes current, and the open one it replaces when it opens one. */
type Switch = { next: Session; replaces?: Session | null }

function nextSession(
  namespace: Namespace,
  sessions: PageSessionDeps,
  handoff?: ObsidionAccount,
): Switch {
  const open = current.get()
  if (namespace.id !== null && (pageAccount ??= namespace.id) !== namespace.id) {
    console.error("[session] another account signed in on this page; it serves the first one")
    return open ? { next: open } : nextSession(namespaceOf(null), sessions)
  }
  // A hand-off over a record that failed to open gets a new session, which reads the save.
  const failed =
    handoff && open?.accountRecord?.view.get().failed && open.namespace.id === namespace.id
  if (open && !failed && (open.namespace.id === namespace.id || open.namespace.id !== null)) {
    if (handoff) open.account?.handOff(handoff)
    return { next: open }
  }
  return { next: openSession(sessions(namespace, handoff)), replaces: open }
}

/**
 * Makes the namespace's session current: at boot and from the demo seed. The same namespace keeps
 * the open session, which takes `handoff` as its account, unless its account record failed to
 * open; an open account's session stays until it closes. Another account's never opens on this
 * page: its sign-in reloads first, and reaching here instead is a bug. `sessions` builds the deps
 * of a session this opens.
 */
export function switchSession(
  namespace: Namespace,
  sessions: PageSessionDeps,
  handoff?: ObsidionAccount,
): Session {
  const { next, replaces } = nextSession(namespace, sessions, handoff)
  if (replaces === undefined) return next
  replaces?.close()
  current.set(next)
  return next
}

/**
 * Gives the account a sign-in built to the committed account's session, which it returns: a flow
 * that started in `session` carries on in that one.
 */
export const handOffAccount = (session: Session, account: ObsidionAccount): Session =>
  session.page.switchTo(activeNamespace(session.device), account)

/** Stops the open session's work for a page that is leaving; it stays current for the last render. */
export function stopSession(): void {
  current.get()?.close()
}

export function closeSession(): void {
  current.get()?.close()
  current.set(null)
}

/** Resolves once each store the first render reads has loaded or failed. */
export const sessionLoaded = async (open: Session): Promise<void> =>
  void (await Promise.allSettled([open.registrations.ready, open.identity.ready]))

/**
 * Follows each saved change of the session pointers: a sign-in, or a rejected key's removal. A
 * session it opens becomes current once its registrations and identity have loaded, so no reader
 * sees them unloaded; the replaced session's work stops at once.
 */
export async function followSavedSession(
  device: ReadonlyStore<DeviceState>,
  sessions: PageSessionDeps,
): Promise<void> {
  const namespace = activeNamespace(device)
  const open = current.get()
  const { next, replaces } =
    namespace.id === null && open && open.namespace.id !== null
      ? { next: openSession(sessions(namespace)), replaces: open }
      : nextSession(namespace, sessions)
  replaces?.close()
  await sessionLoaded(next)
  if (replaces === undefined) return
  // A switch that landed while this one loaded stands.
  if (current.get() !== replaces) return next.close()
  current.set(next)
}

/** What a commit takes from the session it starts in: the page's auth, pointers and switch. */
export type CommitScope = Pick<Session, "auth" | "device"> & { page: PageSessions }

/**
 * Commits a sign-in's secret, and hands back the committed namespace's session: the commit waits
 * for the page to follow its pointers, so that is the session it made current.
 */
export async function commitSecret(
  session: CommitScope,
  input: CommitSecretInput,
  stillOwns: () => boolean,
): Promise<{ generation: number; session: Session } | false> {
  const generation = await session.auth.commitSecret(input, stillOwns)
  if (generation === false) return false
  return { generation, session: session.page.switchTo(activeNamespace(session.device)) }
}

/** The open session's account record; none for a visitor or before a session opens. */
export const accountsOfSession = () => current.get()?.accountRecord ?? null

/**
 * The committed account's record. A sign-in commits before the page switches to it, so a commit
 * of another account than `session`'s writes to that account's own namespace.
 */
export function signedInAccount(
  session: Pick<Session, "device" | "namespace" | "accountRecord" | "database" | "page">,
): AccountRecord {
  const committed = activeNamespace(session.device)
  const record =
    session.namespace.prefix === committed.prefix
      ? session.accountRecord
      : committed.id === null
      ? null
      : createAccountRecord({
          db: session.database.scoped(committed.prefix),
          now: session.page.now,
        })
  if (!record) throw new WalletError("wallet.notReady", "no account session")
  return record
}

/** The open session; a view renders only once boot opens one. */
export function useSession(): Session {
  const open = useStore(current.readonly)
  if (!open) throw new WalletError("unknown", "no session is open")
  return open
}

/** Builds the session's token and TEE signer once `ready`; they stay up for the session. */
export function useStartAssets(ready: boolean): void {
  const { assetsWanted } = useSession()
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (ready) assetsWanted.set(true)
  }, [ready, assetsWanted])
}
