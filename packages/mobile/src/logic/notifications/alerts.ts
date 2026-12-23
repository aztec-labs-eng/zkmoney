import type {
  EngineActivity,
  EngineNotifications,
  NotificationItem,
  RequestNotice,
} from "@obsidion/mobile-engine/protocol"
import { entryTap } from "./notifications.ts"

/** What the app needs of the native links module. Only Android checks in the background. */
export interface AlertsNative {
  takeAlert?(): Promise<string | null>
  addListener(event: "onAlert", listener: () => void): { remove(): void }
}

/** The background check's alert that the person tapped, until the app opened its entry. */
export interface TappedAlert {
  /** The id its entry has in Notifications. */
  get(): string | undefined
  subscribe(listener: () => void): () => void
  /** Forgets alert `id`, unless the person tapped another since. */
  done(id: string): void
}

export function followAlerts(native: AlertsNative): TappedAlert {
  let tapped: string | undefined
  const listeners = new Set<() => void>()
  const set = (next: string | undefined) => {
    tapped = next
    for (const listener of listeners) listener()
  }
  const take = async () => {
    const id = await native.takeAlert?.()
    if (id) set(id)
  }
  if (native.takeAlert) {
    native.addListener("onAlert", () => void take())
    void take()
  }
  return {
    get: () => tapped,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    done: (id) => {
      if (tapped === id) set(undefined)
    },
  }
}

/** The entry of tapped alert `id`, once Notifications lists it and a tap on it opens something. */
export function alertEntry(
  id: string,
  notifications: EngineNotifications | undefined,
  activity: EngineActivity | undefined,
): { request: RequestNotice } | { item: NotificationItem } | undefined {
  const request = notifications?.requests.find((notice) => notice.id.toLowerCase() === id)
  if (request) return { request }
  const item = notifications?.items.find((entry) => entry.id === id)
  const tap = item && entryTap(item, activity)
  return item && tap && tap !== "read" ? { item } : undefined
}
