/**
 * Cross-tab mutexes for storage read-modify-write cycles, backed by the Web Locks API so two tabs'
 * cycles serialize (KTD-3). Injected into the front-core stores at app construction.
 */
import type { StorageLock } from "@obsidion/front-core"

// Degrades to a direct call where Web Locks is unavailable — single-context behavior matches mobile.
const webLock =
  (name: string): StorageLock =>
  <T>(fn: () => Promise<T>): Promise<T> =>
    navigator.locks?.request ? (navigator.locks.request(name, () => fn()) as Promise<T>) : fn()

/** Guards ContactStorage plus the connect handshake stores (distinct keys, one mutex). */
export const CONTACTS_WRITE_LOCK = "contacts-write"
export const contactsWriteLock: StorageLock = webLock(CONTACTS_WRITE_LOCK)

/** Guards RequestStorage. */
export const REQUESTS_WRITE_LOCK = "requests-write"
export const requestsWriteLock: StorageLock = webLock(REQUESTS_WRITE_LOCK)
