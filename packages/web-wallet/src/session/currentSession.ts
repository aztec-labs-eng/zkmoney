import { memoryStore, type ReadonlyStore, type Session, type Store } from "@obsidion/front-core"
import { createContext } from "react"
import type { DeviceState } from "../platform/storage/deviceKeys"

export interface CurrentSession {
  readonly open: Store<Session | null>
  served: string | undefined
}

export const currentSession = (): CurrentSession => ({
  open: memoryStore<Session | null>(null),
  served: undefined,
})

export const CurrentSessionContext = createContext<CurrentSession | null>(null)

export function servesAnotherAccount(
  current: CurrentSession,
  device: ReadonlyStore<DeviceState>,
): boolean {
  const id = device.get().storageId
  return id !== null && current.served !== undefined && id !== current.served
}

export function stopSession(current: CurrentSession): void {
  current.open.get()?.close()
}

export function closeSession(current: CurrentSession): void {
  current.open.get()?.close()
  current.open.set(null)
}

export const accountsOfSession = (current: CurrentSession) =>
  current.open.get()?.accountRecord ?? null
