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

export const activeNamespace = (device: ReadonlyStore<DeviceState>): Namespace =>
  namespaceOf(device.get().storageId)

export interface PageSessionDeps {
  current: CurrentSession
  open(namespace: Namespace, handoff?: ObsidionAccount): SessionDeps
}

export interface PageSessions {
  switchTo(namespace: Namespace, handoff?: ObsidionAccount): Session
}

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
  const failed =
    handoff && open?.accountRecord?.view.get().failed && open.namespace.id === namespace.id
  if (open && !failed && (open.namespace.id === namespace.id || open.namespace.id !== null)) {
    if (handoff) open.account?.handOff(handoff)
    return { next: open }
  }
  return { next: openSession(sessions.open(namespace, handoff)), replaces: open }
}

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

export const handOffAccount = (session: Session, account: ObsidionAccount): Session =>
  session.page.switchTo(activeNamespace(session.device), account)

export const sessionLoaded = async (open: Session): Promise<void> =>
  void (await Promise.allSettled([open.registrations.ready, open.identity.ready]))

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
  if (current.get() !== replaces) return next.close()
  current.set(next)
}

export type CommitScope = Pick<Session, "auth" | "device"> & { page: PageSessions }

export async function commitSecret(
  session: CommitScope,
  input: CommitSecretInput,
  stillOwns: () => boolean,
): Promise<{ generation: number; session: Session } | false> {
  const generation = await session.auth.commitSecret(input, stillOwns)
  if (generation === false) return false
  return { generation, session: session.page.switchTo(activeNamespace(session.device)) }
}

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

export const useOpenSession = (): Session | null => useStore(useOpened())

const NO_IDENTITY = memoryStore<IdentityView>({ value: null, loaded: true, failed: false }).readonly

export const useOpenIdentity = (): ReadonlyStore<IdentityView> =>
  useOpenSession()?.identity ?? NO_IDENTITY

export const useSession = (): Session => useSessionOf(useOpened())

export function useSessionKey(): number {
  const session = useSession()
  const [seen, setSeen] = useState({ session, count: 0 })
  if (seen.session !== session) setSeen({ session, count: seen.count + 1 })
  return seen.count
}
