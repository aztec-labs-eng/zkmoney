import type {
  ActivityItem,
  EngineActivity,
  EngineContacts,
  EngineNotifications,
  NotificationItem,
  NotificationOpens,
  RequestNotice,
} from "@obsidion/mobile-engine/protocol"
import type { IconName, NotificationRowProps } from "@obsidion/mobile-ds"
import { contactOf, rowWords } from "../contacts/contacts.ts"
import { fill } from "../fill/fill.ts"
import { copy } from "./notifications.copy.ts"

/** front-core's icon names, SF Symbols, as the app's glyphs draw them, as the web's panel maps them. */
const GLYPHS: Readonly<Record<string, IconName>> = {
  "arrow.down.left": "arrow-down-left",
  "arrow.up.right": "arrow-up-right",
  "link": "link",
  "checkmark.circle": "check",
  "checkmark.circle.fill": "check",
  "exclamationmark.triangle": "alert",
  "exclamationmark.triangle.fill": "alert",
  "xmark.circle.fill": "x-bold",
  "arrow.uturn.backward": "reply",
  "person.crop.circle.badge.plus": "user-follow",
  "clock.arrow.circlepath": "history-clock",
  "key": "key",
}

/** An entry's disc: a spinner while its work runs, else its glyph, on the bad tone for a failure. */
export function notificationMark(item: NotificationItem): NotificationRowProps["mark"] {
  if (item.pending) return "pending"
  return { icon: GLYPHS[item.icon] ?? "bell", tone: item.severity === "error" ? "bad" : "brand" }
}

/** A request's disc: the clock its open bubble in the sender's chat shows. */
export const REQUEST_MARK: NotificationRowProps["mark"] = { icon: "clock", tone: "brand" }

/** A reminder's disc. */
export const REMINDER_MARK: NotificationRowProps["mark"] = { icon: "bell", tone: "brand" }

/** How many entries and requests the person has not seen. */
export const unreadCount = (notifications: EngineNotifications | undefined) =>
  notifications
    ? [...notifications.items, ...notifications.requests].filter((entry) => !entry.read).length
    : 0

/**
 * Whether Notifications lists request `id`, or its reminder, as not yet seen, so opening the request
 * should mark them seen.
 */
export const unseenRequest = (notifications: EngineNotifications | undefined, id: string) =>
  !!notifications?.requests.some((r) => r.requestId === id && !r.read)

/**
 * The Activity row an entry opens, as the web's bell finds it, or none while Activity doesn't list
 * it. A deposit's later payment falls back to the address's own row, which stands in for it once it
 * is no longer listed apart.
 */
export function openedRow(
  opens: NotificationOpens | undefined,
  items: readonly ActivityItem[],
): ActivityItem | undefined {
  if (!opens || "protection" in opens || "split" in opens) return undefined
  const byTx = (hash: string) =>
    items.find(({ tx }) => tx?.hash.toLowerCase() === hash.toLowerCase())
  if ("deposit" in opens) {
    const id = opens.deposit.toLowerCase()
    const [address] = id.split(":")
    const deposits = items.filter((row) => row.kind === "deposit")
    return (
      deposits.find((row) => row.id.toLowerCase() === id) ??
      deposits.find((row) => row.id.toLowerCase() === address)
    )
  }
  if ("withdrawal" in opens) {
    const row = items.find(
      (row) =>
        (row.kind === "withdrawal" && row.id === opens.withdrawal) ||
        (row.kind === "savingsMove" && row.burn === opens.withdrawal),
    )
    return row ?? (opens.tx === undefined ? undefined : byTx(opens.tx))
  }
  if ("request" in opens) return items.find((row) => row.id === opens.request)
  return byTx(opens.tx)
}

/**
 * What a tap on an entry does: open Account protection for a key's add, read or not, when the build
 * shows it (`protection`), a split's page when the build splits bills (`splits`), which outlives
 * the split's row, or the Activity row it names, or else mark it read. A read entry with no row
 * does nothing, and so does one whose row Activity may still list once it has loaded. The web's
 * bell counts the same tap as opening the entry, which clears an ended one other than a payment's
 * result; here it only turns read.
 */
export function entryTap(
  item: NotificationItem,
  activity: EngineActivity | undefined,
  protection = false,
  splits = false,
): { open: ActivityItem } | { split: number } | "protection" | "read" | undefined {
  if (item.opens && "protection" in item.opens)
    return protection ? "protection" : item.read ? undefined : "read"
  if (item.opens && "split" in item.opens)
    return splits ? { split: item.opens.split } : item.read ? undefined : "read"
  const row = openedRow(item.opens, activity?.items ?? [])
  if (row) return { open: row }
  return item.read || (item.opens && !activity?.complete) ? undefined : "read"
}

/** A row of the list: a bell entry, or a request a contact sent or their reminder of it. */
export type Listed =
  | { kind: "entry"; item: NotificationItem }
  | { kind: "request"; notice: RequestNotice }

/** The bell's entries and the contacts' requests in one list, newest first. The bell keeps its order. */
export function listed(notifications: EngineNotifications | undefined): Listed[] {
  if (!notifications) return []
  const { items, requests } = notifications
  const rows: Listed[] = []
  let i = 0
  let j = 0
  for (;;) {
    const item = items[i]
    const notice = requests[j]
    if (item && (!notice || item.ts >= notice.ts)) {
      rows.push({ kind: "entry", item })
      i++
    } else if (notice) {
      rows.push({ kind: "request", notice })
      j++
    } else return rows
  }
}

/** A request's words: who asks, for what, and their note. A reminder names who and the amount. */
export function requestWords(
  notice: RequestNotice,
  contacts: EngineContacts | undefined,
): Pick<NotificationRowProps, "title" | "description"> {
  const contact = contactOf(contacts, notice.tag)
  const who = rowWords(contact ?? { tag: notice.tag, name: notice.tag }).title
  const { amount, note } = notice
  if (notice.reminder) {
    return {
      title: copy.reminder.title,
      description: fill(copy.reminder.description, { who, amount }),
    }
  }
  return {
    title: copy.request.title,
    description: note
      ? fill(copy.request.noted, { who, amount, note })
      : fill(copy.request.description, { who, amount }),
  }
}
