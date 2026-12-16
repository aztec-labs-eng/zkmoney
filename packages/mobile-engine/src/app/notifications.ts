// The account's bell: the web's bell flow over the Session, with each entry worded on the page, and
// beside it the open requests the account's contacts sent it.
import { bestEffort, WalletError } from "@obsidion/core/errors"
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
import type { AssetUnits } from "@obsidion/wallet-features/flows/token/assetUnits"
import { operationIdOf } from "@obsidion/wallet-features/operations/operationEntries"
import type {
  EngineNotifications,
  NotificationItem,
  NotificationOpens,
  NotificationsAction,
} from "../protocol"
import { openRequestNotices, type ContactAsk } from "./requestNotices"

export interface AccountNotifications {
  list: ReadonlyStore<EngineNotifications>
  action(params: NotificationsAction): null
  close(): void
}

/**
 * An entry's words, as the web's bell says them. A deposit or a withdrawal on its way leads with its
 * figure, which here takes the sign of the way its money moves the balance, as every figure the app
 * shows on its own does (Théo, 2026-12-04). A Savings move and an upgrade keep the web's words. An
 * investing asset's deposit or withdrawal reads in the asset's `units`.
 */
function wordsOf(entry: NotificationEntry, units?: AssetUnits) {
  // The page bridges no chain in, so no entry names an origin chain.
  const words = notificationText(entry, undefined, undefined, units)
  const { about } = entry
  if (about.kind !== "bridgeLive" || about.migration) return words
  const { item } = about
  if (item.kind === "bridge.withdrawal" && (item.record.skyMove || about.move)) return words
  const sign = item.kind === "bridge.withdrawal" ? "-" : "+"
  return { ...words, description: `${sign}${words.description}` }
}

/**
 * Whether the app's bell lists an entry. A request link that published is left out (Théo,
 * 2026-12-07). A link that failed to publish stays: it tells the person to share again. A contact's
 * request, a split share or not, is left out too: an owed one lists as a request notice, and the
 * bell lists no paid request. So is a payer's word that they paid another way, which the app's
 * links and requests offer no way to give.
 */
function listedInBell({ about }: NotificationEntry): boolean {
  if (about.kind === "incomingRequest" || about.kind === "claimedPaid") return false
  return !(
    about.kind === "operation" &&
    about.record.flow === "request-link" &&
    about.record.state === "settled"
  )
}

/**
 * The Activity row an entry opens, as the web's bell routes it. Any other entry opens nothing here:
 * Activity lists no bridge-in or upgrade run, and the app has none of the web's other places, such as
 * the migration dialog, a claim, the Passkeys sheet or account history.
 */
function opensOf(target: NotificationEntry["target"]): NotificationOpens | undefined {
  switch (target.type) {
    case "bridge.txDetail":
      return target.bridgeKind === "deposit"
        ? { deposit: target.sourceId }
        : { withdrawal: target.sourceId, ...(target.l2TxHash && { tx: target.l2TxHash }) }
    case "transfer.txDetail":
    case "paylink.claimed":
    case "paylink.reclaimable":
    case "reorg.txDetail":
      return { tx: target.txHash }
    case "request.share":
      return { request: target.requestId }
    default:
      return undefined
  }
}

/** An entry as the app lists it. */
export function notificationItem(entry: NotificationEntry, units?: AssetUnits): NotificationItem {
  const opens = opensOf(entry.target)
  return {
    id: entry.id,
    ...wordsOf(entry, units),
    ts: entry.timestampMs,
    severity: entry.severity,
    icon: entry.icon,
    pending: entry.pending,
    read: entry.read,
    ...(opens && { opens }),
  }
}

/**
 * `asks`: the open requests the account's contacts sent it, newest first. `asked`: the ids of every
 * open request sent to it, once read. `units`: the investing assets' symbols.
 */
export function openNotifications(
  session: Pick<Session, "bell" | "notifications" | "operations" | "db">,
  clock: Pick<Page, "now" | "seconds">,
  asks: ReadonlyStore<readonly ContactAsk[]>,
  asked: ReadonlyStore<readonly string[] | undefined>,
  units: ReadonlyStore<AssetUnits | undefined>,
): AccountNotifications {
  const shown = memoryStore(false)
  const flow = openBellFlow({ session, open: shown.readonly, clock }, () => ({ held: false }))
  const stop = new AbortController()
  flow.start(stop.signal)
  const requests = openRequestNotices(asks, asked, session.db)
  const entry = (id: string) => {
    const found = selectBellList(session.bell.get()).entries.find((e) => e.id === id)
    if (!found) throw new WalletError("invariant", "no such notification")
    return found
  }
  /** Marks an entry read: an operation's on its record, any other in the bell's store. */
  const read = ({ id }: NotificationEntry) => {
    const operationId = operationIdOf(id)
    if (operationId)
      void bestEffort(
        "unknown",
        session.operations.apply(operationId, { type: "read", at: clock.now() }),
      )
    else void bestEffort("unknown", session.notifications.markRead([id]))
  }
  const list = derived(
    [session.bell, requests.list, units] as const,
    (bell, requests, assetUnits): EngineNotifications => ({
      items: selectBellList(bell)
        .entries.filter(listedInBell)
        .map((entry) => notificationItem(entry, assetUnits)),
      requests,
    }),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )
  return {
    list,
    action(params) {
      switch (params.action) {
        case "show":
          shown.set(true)
          return null
        case "hide":
          // As the bell's entries, leaving the list marks the requests it showed read.
          if (shown.get()) requests.read()
          shown.set(false)
          return null
        case "dismiss":
          flow.dismiss(params.id)
          return null
        case "clear":
          flow.clearAll()
          requests.clear()
          return null
        case "openRequest":
          requests.read(
            requests.list
              .get()
              .filter(({ requestId }) => requestId === params.id)
              .map(({ id }) => id),
          )
          return null
        case "dismissRequest":
          requests.clear([params.id])
          return null
        case "open": {
          // As the web's: a payment's result turns read, and any other ended entry clears. A live
          // one stays, read.
          const opened = entry(params.id)
          flow.opened(opened)
          if (opened.pending) read(opened)
          return null
        }
        case "read":
          read(entry(params.id))
          return null
      }
    },
    close: () => stop.abort(),
  }
}
