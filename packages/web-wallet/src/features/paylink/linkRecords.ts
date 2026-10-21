/**
 * Local index of payment links this browser created or opened. The fragment IS the link — nothing
 * on-chain enumerates them (the roster and secret ride the URL, not the chain) — so this local
 * record is the only way to list "your links" and reopen a pot without keeping the URL around.
 * One JSON array under one key of the account's localStorage namespace (`accountLocalStorage`),
 * newest first, fail-closed on any malformed read.
 */
/** Minimal storage surface (localStorage-shaped) so tests inject a plain Map-backed fake. */
export interface DraftStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const LINK_RECORDS_KEY = "link-records"
/** Oldest records fall off past this; a browser-local convenience list, not an archive. */
const MAX_RECORDS = 200

export type LinkRecordFlavor = "direct" | "email" | "split"

export interface LinkRecord {
  /** The self-contained reconstruction payload (rides `/link#…`); also the record's identity. */
  fragment: string
  flavor: LinkRecordFlavor
  /** Whether this browser created the link or opened one it was handed. */
  role: "created" | "opened"
  /** Display hint: "$12.50" for direct/email, "4 members" for split. */
  detail: string
  /** Pots: the name their members gave it. Display only, and often absent. */
  name?: string
  createdAt: number
  /** Off the Pots list on this device. Kept, so Activity still names the pot's payments. */
  hidden?: true
}

function isRecord(value: unknown): value is LinkRecord {
  if (!value || typeof value !== "object") return false
  const r = value as Partial<LinkRecord>
  return (
    typeof r.fragment === "string" &&
    r.fragment !== "" &&
    (r.flavor === "direct" || r.flavor === "email" || r.flavor === "split") &&
    (r.role === "created" || r.role === "opened") &&
    typeof r.detail === "string" &&
    (r.name === undefined || typeof r.name === "string") &&
    (r.hidden === undefined || r.hidden === true) &&
    typeof r.createdAt === "number" &&
    Number.isFinite(r.createdAt)
  )
}

/** Newest first. Anything malformed reads as an empty list. */
export function listLinkRecords(storage: DraftStorage): LinkRecord[] {
  const raw = storage.getItem(LINK_RECORDS_KEY)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isRecord).sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

/**
 * Insert or refresh one record, deduped by fragment. An existing record keeps its createdAt, its
 * "created" role (opening a link you created must not demote it) and its hidden flag; everything
 * else updates.
 */
export function rememberLink(
  storage: DraftStorage,
  record: Omit<LinkRecord, "createdAt">,
  now: number = Date.now(),
): void {
  const rest = listLinkRecords(storage).filter((r) => r.fragment !== record.fragment)
  const existing = listLinkRecords(storage).find((r) => r.fragment === record.fragment)
  const merged: LinkRecord = {
    ...record,
    role: existing?.role === "created" ? "created" : record.role,
    createdAt: existing?.createdAt ?? now,
    ...(existing?.hidden ? { hidden: true as const } : {}),
  }
  storage.setItem(LINK_RECORDS_KEY, JSON.stringify([merged, ...rest].slice(0, MAX_RECORDS)))
}

/** Takes a link off the Pots list for good: reopening it or a sync leaves it off. */
export function hideLink(storage: DraftStorage, fragment: string): void {
  const records = listLinkRecords(storage).map((r) =>
    r.fragment === fragment ? { ...r, hidden: true as const } : r,
  )
  storage.setItem(LINK_RECORDS_KEY, JSON.stringify(records))
}

export function forgetLink(storage: DraftStorage, fragment: string): void {
  const rest = listLinkRecords(storage).filter((r) => r.fragment !== fragment)
  storage.setItem(LINK_RECORDS_KEY, JSON.stringify(rest))
}
