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
  type IdentityView,
  type Namespace,
  type ReadonlyStore,
  type Session,
  type SessionDeps,
} from "@obsidion/front-core"
import { useSessionOf, useStore } from "@obsidion/front-core/react"
import type { CommitSecretInput, ObsidionAccount } from "@obsidion/sdk"
import { useContext, useState } from "react"
import type { DeviceState } from "../platform/storage/deviceKeys"
import { WEB_STORAGE_PREFIX } from "../platform/storage/storageKeys"
import { CurrentSessionContext, type CurrentSession } from "./currentSession"

export const namespaceOf = (id: string | null): Namespace => ({
  id,
  prefix: WEB_STORAGE_PREFIX + (id ? `${id}.` : ""),
})

/** The committed account's namespace, or the anonymous one when there is none. */
export const activeNamespace = (device: ReadonlyStore<DeviceState>): Namespace =>
  namespaceOf(device.get().storageId)

/**
 * The page's current session, and the deps of a new one for a namespace: `app/sessionDeps.ts`
 * builds them.
 */
export interface PageSessionDeps {
  current: CurrentSession
  open(namespace: Namespace, handoff?: ObsidionAccount): SessionDeps
}

/** The page's one way to change sessions; `app/sessionDeps.ts` builds it over the page's deps. */
export interface PageSessions {
  switchTo(namespace: Namespace, handoff?: ObsidionAccount): Session
}

/** The session a switch makes current, and the open one it replaces when it opens one. */
type Switch = { next: Session; replaces?: Session | null }

function nextSession(
  namespace: Namespace,
  sessions: PageSessionDeps,
  handoff?: ObsidionAccount,
): Switch {
  const { current } = sessions
  const open = current.open.get()
  if (namespace.id !== null && (current.served ??= namespace.id) !== namespace.id) {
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
  return { next: openSession(sessions.open(namespace, handoff)), replaces: open }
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
  sessions.current.open.set(next)
  return next
}

/**
 * Gives the account a sign-in built to the committed account's session, which it returns: a flow
 * that started in `session` carries on in that one.
 */
export const handOffAccount = (session: Session, account: ObsidionAccount): Session =>
  session.page.switchTo(activeNamespace(session.device), account)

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
  const current = sessions.current.open
  const open = current.get()
  const { next, replaces } =
    namespace.id === null && open && open.namespace.id !== null
      ? { next: openSession(sessions.open(namespace)), replaces: open }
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

const NO_OPEN_SESSION: ReadonlyStore<Session | null> = memoryStore(null).readonly
const useOpened = () => useContext(CurrentSessionContext)?.open ?? NO_OPEN_SESSION

/**
 * The open session: null before the page is built, before boot opens one, and once sign-out closes
 * it.
 */
export const useOpenSession = (): Session | null => useStore(useOpened())

const NO_IDENTITY = memoryStore<IdentityView>({ value: null, loaded: true, failed: false }).readonly

/** The open session's identity; none before the active tab opens one. */
export const useOpenIdentity = (): ReadonlyStore<IdentityView> =>
  useOpenSession()?.identity ?? NO_IDENTITY

/** The open session; a view renders only once boot opens one. */
export const useSession = (): Session => useSessionOf(useOpened())

/** Changes with each new current Session, a replacement in the same namespace included. */
export function useSessionKey(): number {
  const session = useSession()
  const [seen, setSeen] = useState({ session, count: 0 })
  if (seen.session !== session) setSeen({ session, count: seen.count + 1 })
  return seen.count
}
