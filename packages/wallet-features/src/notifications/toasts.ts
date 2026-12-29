/** A bell's toasts: which entries pop one at a time, and when one leaves. */
import type { NotificationEntry, NotificationState } from "@obsidion/front-core/headless"

/**
 * Toast identity. A live row and its settled outcome are the same entry id, so the key carries the
 * state too: otherwise a row seen in flight would count as already toasted once it settles.
 */
export function toastKey(entry: NotificationEntry): string {
  return entry.pending ? `${entry.id}:pending` : entry.id
}

/**
 * A success already shown lists in the bell without a toast: the top notice says each of the user's
 * own operations is done, and the balance shows it. A failure always toasts.
 */
export function selfEvidentSuccess(entry: NotificationEntry): boolean {
  if (entry.severity !== "success") return false
  const { about } = entry
  switch (about.kind) {
    case "operation":
      return true
    case "bridgeEnded":
      return about.outcome === "done" && !about.migration
    case "bridgeInEnded":
    case "oldVersionWithdrawal":
      return true
    default:
      return false
  }
}

/**
 * Entries the bell should toast: unread, not yet shown, settled, and either first seen since
 * `since` and not in `backlog`, or seen live by this bell. A live row is status; an entry first seen
 * settled before is the backlog behind the bell. A success the balance already shows never toasts.
 */
export function freshToasts(
  entries: NotificationEntry[],
  seen: Set<string>,
  since: number,
  backlog: ReadonlyMap<string, number> = new Map(),
): NotificationEntry[] {
  return entries.filter(
    (e) =>
      !e.read &&
      !e.pending &&
      !selfEvidentSuccess(e) &&
      !seen.has(toastKey(e)) &&
      ((e.firstSeenAt >= since && backlog.get(e.id) !== e.firstSeenAt) ||
        seen.has(toastKey({ ...e, pending: true }))),
  )
}

/**
 * A bell's toasts: the listed entries' keys, the queue (head first), whether the panel is open and
 * whether something else on the page holds them.
 */
export interface Toasts {
  /** Null until the list first hydrates. */
  seen: Set<string> | null
  /**
   * Each state row's `firstSeenAt` when the list first hydrated, listed or not, such as an upgrade
   * waiting on its value. That row listed later is backlog.
   */
  backlog: ReadonlyMap<string, number>
  queue: NotificationEntry[]
  open: boolean
  /** The queue waits, its head unshown, while an open sheet or the keep-open notice asks first. */
  held: boolean
  /**
   * An entry was opened from the open panel: the close that follows leaves the rest unread. Each
   * close and each opening of the panel clears it.
   */
  openedEntry: boolean
}

/** The bell read its list, or its head toast has shown. */
export type ToastsEvent =
  | {
      type: "list"
      entries: NotificationEntry[]
      state: ReadonlyMap<string, NotificationState>
      hydrated: boolean
      open: boolean
      held: boolean
      since: number
    }
  | { type: "shown" }
  /** An entry was opened; it counts only while the panel is open. */
  | { type: "entryOpened" }

/**
 * The toasts after an event. On a list, fresh entries join the queue, opening the panel empties
 * it, and an entry that left the list leaves the queue; `seen` holds the listed entries' keys only,
 * so an entry forgotten and listed again toasts again. A shown head leaves the queue. Returns
 * `toasts` itself when nothing changed.
 */
export function toastsTransition(toasts: Toasts, event: ToastsEvent): Toasts {
  if (event.type === "shown")
    return toasts.queue.length ? { ...toasts, queue: toasts.queue.slice(1) } : toasts
  if (event.type === "entryOpened")
    return toasts.open && !toasts.openedEntry ? { ...toasts, openedEntry: true } : toasts
  let { seen, backlog, queue } = toasts
  if (event.hydrated) {
    const keys = new Set(event.entries.map(toastKey))
    const fresh = seen ? freshToasts(event.entries, seen, event.since, backlog) : []
    if (fresh.length) queue = [...queue, ...fresh]
    if (!seen) backlog = new Map([...event.state.values()].map((row) => [row.id, row.firstSeenAt]))
    if (!seen || keys.size !== seen.size || [...keys].some((k) => !seen?.has(k))) seen = keys
  }
  if (event.open && !toasts.open && queue.length) queue = []
  const listed = new Set(event.entries.map((e) => e.id))
  if (queue.some((e) => !listed.has(e.id))) queue = queue.filter((e) => listed.has(e.id))
  const openedEntry = toasts.openedEntry && event.open && toasts.open
  if (
    seen === toasts.seen &&
    queue === toasts.queue &&
    event.open === toasts.open &&
    event.held === toasts.held &&
    openedEntry === toasts.openedEntry
  )
    return toasts
  return { seen, backlog, queue, open: event.open, held: event.held, openedEntry }
}
