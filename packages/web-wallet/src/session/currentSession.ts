/**
 * The page's current session and the first account it served. The page entry builds one holder;
 * views read the open session through `CurrentSessionContext`, and code outside React receives the
 * session it runs in instead.
 */
import { memoryStore, type ReadonlyStore, type Session, type Store } from "@obsidion/front-core"
import { createContext } from "react"
import type { DeviceState } from "../platform/storage/deviceKeys"

/** No other account's stores open before the page reloads, so `served` never changes once set. */
export interface CurrentSession {
  readonly open: Store<Session | null>
  served: string | undefined
}

export const currentSession = (): CurrentSession => ({
  open: memoryStore<Session | null>(null),
  served: undefined,
})

/** The page entry provides its `CurrentSession` to every view under it. */
export const CurrentSessionContext = createContext<CurrentSession | null>(null)

/** Whether the committed account is not the one this page served, so the page must reload. */
export function servesAnotherAccount(
  current: CurrentSession,
  device: ReadonlyStore<DeviceState>,
): boolean {
  const id = device.get().storageId
  return id !== null && current.served !== undefined && id !== current.served
}

/** Stops the open session's work for a page that is leaving; it stays current for the last render. */
export function stopSession(current: CurrentSession): void {
  current.open.get()?.close()
}

export function closeSession(current: CurrentSession): void {
  current.open.get()?.close()
  current.open.set(null)
}

/** The open session's account record; none for a visitor or before a session opens. */
export const accountsOfSession = (current: CurrentSession) =>
  current.open.get()?.accountRecord ?? null

/** The open session, for a page port whose calls run in the account's session: the card vaults. */
export const openSessionOf = (current: CurrentSession) => current.open.get()
