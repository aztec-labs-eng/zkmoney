// The account's bell: the web's bell flow over the Session, with each entry worded on the page.
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  type NotificationEntry,
  type Page,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import {
  openBellFlow,
  selectBellList,
} from "@obsidion/wallet-features/flows/notifications/bellFlow"
import { notificationText } from "@obsidion/wallet-features/flows/notifications/notificationText"
import type { EngineNotifications, NotificationItem, NotificationsAction } from "../protocol"

export interface AccountNotifications {
  list: ReadonlyStore<EngineNotifications>
  action(params: NotificationsAction): null
  close(): void
}

/** An entry as the app lists it. */
export function notificationItem(entry: NotificationEntry): NotificationItem {
  const { target } = entry
  const txHash =
    "txHash" in target ? target.txHash : "l2TxHash" in target ? target.l2TxHash : undefined
  return {
    id: entry.id,
    // The page bridges no chain in, so no entry names an origin chain.
    ...notificationText(entry),
    ts: entry.timestampMs,
    severity: entry.severity,
    icon: entry.icon,
    pending: entry.pending,
    read: entry.read,
    ...(txHash && { txHash }),
  }
}

export function openNotifications(
  session: Pick<Session, "bell" | "notifications" | "operations">,
  clock: Pick<Page, "now" | "seconds">,
): AccountNotifications {
  const shown = memoryStore(false)
  const flow = openBellFlow({ session, open: shown.readonly, clock }, () => ({}))
  const stop = new AbortController()
  flow.start(stop.signal)
  const list = derived(
    [session.bell],
    (bell): EngineNotifications => ({ items: selectBellList(bell).entries.map(notificationItem) }),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )
  return {
    list,
    action(params) {
      switch (params.action) {
        case "show":
        case "hide":
          shown.set(params.action === "show")
          return null
        case "dismiss":
          flow.dismiss(params.id)
          return null
        case "clear":
          flow.clearAll()
          return null
        case "open": {
          const entry = selectBellList(session.bell.get()).entries.find((e) => e.id === params.id)
          if (!entry) throw new WalletError("invariant", "no such notification")
          flow.opened(entry)
          return null
        }
      }
    },
    close: () => stop.abort(),
  }
}
