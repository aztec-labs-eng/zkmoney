/**
 * The account's stores, built once per page and handed down by `useSession`. A page serves one
 * account: another account's sign-in reloads the page (`reloadIfSessionSwitched`), so nothing here
 * follows an account change. A page with no account, such as a link's visitor, runs on the
 * anonymous namespace until its first sign-in replaces it.
 */
import {
  ContactStorage,
  WalletError,
  createActivity,
  createNotifications,
  createRequests,
  derived,
  getActiveNetworkId,
  memoryStore,
  prefixedKv,
  useStore,
  watchNotifications,
  watchPayerApprovals,
  type KvStore,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { walletIdentity } from "../features/identity/walletIdentity"
import { bell, notificationSources } from "../features/notifications/notifications"
import { wallClock } from "../lib/clock"
import { contactActivity, feedSources, registrationRecords } from "../ui/activity/feedSources"
import { getActiveStorageId } from "./storage/activeStorage"
import { contactsWriteLock } from "./storage/contactsLock"
import { depositRecords, legacyUnlisted } from "./storage/requests"
import { WEB_STORAGE_PREFIX } from "./storage/storageKeys"
import { walletStorage } from "./storage/walletStorage"
import { webStorage } from "./storage/WebStorageAdapter"

/** `id` is null for the namespace a page with no account writes under. */
export type Account = { readonly id: string | null; readonly prefix: string }

/** The committed account, or the anonymous namespace when there is none. */
export function activeAccount(): Account {
  const id = getActiveStorageId()
  return { id, prefix: WEB_STORAGE_PREFIX + (id ? `${id}.` : "") }
}

function build(account: Account, storage: KvStore) {
  const ended = new AbortController()
  const kv = prefixedKv(storage, account.prefix, ended.signal)
  const activity = createActivity({ kv, networkId: getActiveNetworkId })
  const requests = createRequests({
    kv,
    payments: derived([activity.rows, depositRecords()] as const, (rows, sipa) => ({
      rows,
      deposits: sipa.records,
    })),
    legacyUnlisted,
  })
  const notifications = createNotifications(kv)
  const identity = walletIdentity()
  const feed = feedSources(activity, requests)
  const sources = notificationSources(feed, identity)
  const contacts = ContactStorage.get(webStorage, contactsWriteLock)
  const stops = [
    // The payer of each paid request becomes a full contact.
    watchPayerApprovals({
      requests,
      rows: activity.rows,
      approve: (address) => contacts.approveAutoAdded(address),
    }),
    watchNotifications(sources, wallClock, notifications),
  ]
  return {
    account,
    /** The account's namespace: a scan cursor kept here saves with the rows. */
    kv,
    activity,
    requests,
    notifications,
    identity,
    /** The records the activity feed reads. */
    feed,
    contactActivity: contactActivity(activity, requests),
    /** This wallet's registrations, live and replaced. */
    registrations: registrationRecords(),
    bell: bell(sources, notifications),
    /** Stops the session's watchers; its namespace stops hearing commits. */
    close: () => {
      for (const stop of stops) stop()
      ended.abort()
    },
  }
}

export type Session = ReturnType<typeof build>

const current = memoryStore<Session | null>(null)

/** The open session: null before boot opens one and once sign-out closes it. */
export const openedSession: ReadonlyStore<Session | null> = current.readonly

/**
 * The account's session, opened at boot, on sign-in and by the demo seed. The same account returns
 * the open session. A session for another account stays open: the caller reloads the page.
 */
export function openSession(account: Account, storage: KvStore = walletStorage): Session {
  const open = current.get()
  if (open && (open.account.id === account.id || open.account.id !== null)) return open
  open?.close()
  const session = build(account, storage)
  current.set(session)
  return session
}

export function closeSession(): void {
  current.get()?.close()
  current.set(null)
}

function opened(open: Session | null): Session {
  if (!open) throw new WalletError("unknown", "no session is open")
  return open
}

export const session = (): Session => opened(current.get())

export const useSession = (): Session => opened(useStore(current.readonly))
