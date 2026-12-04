// The open requests the account's contacts sent it, which the bell lists beside its own entries,
// and what the person did with each. The web's bell lists no request, so the page keeps these marks
// itself, with the account's records.
import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  type Database,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import type { RequestNotice } from "../protocol"

const KEY = "mobile/requestNotices"

/** How many ids each mark keeps, oldest dropped first. An answered request leaves the list anyway. */
const KEPT = 200

/** An open request one of the account's contacts sent it, as the feed lists it. */
export type ContactAsk = Omit<RequestNotice, "read">

/** The requests the person has seen, and the ones they cleared. */
interface Marks {
  read: readonly string[]
  cleared: readonly string[]
}

const NONE: Marks = { read: [], cleared: [] }

const ids = (value: unknown) =>
  Array.isArray(value) && value.every((id) => typeof id === "string") ? (value as string[]) : []

/** `value` as the kept marks; anything else reads as none. */
export function marksOf(value: unknown): Marks {
  if (typeof value !== "object" || value === null) return NONE
  const { read, cleared } = value as Record<string, unknown>
  return { read: ids(read), cleared: ids(cleared) }
}

export interface RequestNotices {
  /** The requests the bell lists: none until the marks are read. */
  list: ReadonlyStore<RequestNotice[]>
  /** Marks `listed` read, or every request the list holds. */
  read(listed?: readonly string[]): void
  /** Clears `listed` from the list, or every request it holds. */
  clear(listed?: readonly string[]): void
}

/**
 * The requests in `asks` with the marks kept in `db`, the account's records. A mark that fails to
 * save holds for this page alone.
 */
export function openRequestNotices(
  asks: ReadonlyStore<readonly ContactAsk[]>,
  db: Database,
): RequestNotices {
  const marks = memoryStore<Marks | undefined>(undefined)
  void bestEffort("unknown", db.get(KEY)).then((kept) =>
    marks.set(
      kept === undefined ? NONE : bestEffortSync("unknown", () => marksOf(JSON.parse(kept)), NONE),
    ),
  )
  const list = derived(
    [asks, marks] as const,
    (asks, marks): RequestNotice[] =>
      marks
        ? asks
            .filter(({ id }) => !marks.cleared.includes(id))
            .map((ask) => ({ ...ask, read: marks.read.includes(ask.id) }))
        : [],
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )
  const mark = (which: keyof Marks, listed: readonly string[] | undefined) => {
    const current = marks.get()
    if (!current) return
    const more = (listed ?? list.get().map(({ id }) => id)).filter(
      (id) => !current[which].includes(id),
    )
    if (more.length === 0) return
    const next = { ...current, [which]: [...current[which], ...more].slice(-KEPT) }
    marks.set(next)
    void bestEffort(
      "unknown",
      db.write(async (w) => w.put(KEY, JSON.stringify(next))),
    )
  }
  return {
    list,
    read: (listed) => mark("read", listed),
    clear: (listed) => mark("cleared", listed),
  }
}
