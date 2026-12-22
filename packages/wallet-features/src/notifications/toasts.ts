import type { NotificationEntry, NotificationState } from "@obsidion/front-core/headless"

export function toastKey(entry: NotificationEntry): string {
  return entry.pending ? `${entry.id}:pending` : entry.id
}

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

export interface Toasts {
  seen: Set<string> | null
  backlog: ReadonlyMap<string, number>
  queue: NotificationEntry[]
  open: boolean
  held: boolean
  openedEntry: boolean
}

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
  | { type: "entryOpened" }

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
