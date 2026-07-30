/**
 * Cross-tab mutex for contact-book writes, backed by the Web Locks API so two tabs' read-modify-
 * write cycles serialize (KTD-3). Injected into `ContactStorage.get` at app construction.
 */
import type { StorageLock } from "@obsidion/front-core"

export const CONTACTS_WRITE_LOCK = "contacts-write"

// Degrades to a direct call where Web Locks is unavailable — single-context behavior matches mobile.
export const contactsWriteLock: StorageLock = <T>(fn: () => Promise<T>): Promise<T> =>
  navigator.locks?.request
    ? (navigator.locks.request(CONTACTS_WRITE_LOCK, () => fn()) as Promise<T>)
    : fn()
