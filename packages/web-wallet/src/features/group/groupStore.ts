/**
 * Local index of the groups this browser belongs to. A group is a shared ledger of real-world
 * costs, not an escrow: nothing on chain names it, so this record IS the group's definition — its
 * id, what the members call it, and the roster every device has to agree on before any entry can
 * be verified.
 *
 * One JSON array under one key of the account's localStorage namespace, newest first, fail-closed
 * on any malformed read, the same shape `linkRecords` and `potDraft` use. A row that will not decode is dropped on its own.
 *
 * The roster carries each member's pot-signing pubkey and account address as they become known.
 * A member with no pubkey yet is in the group but cannot have their entries verified, so the
 * ledger ingest drops them until their join lands and the creator re-announces.
 */
import type { DraftStorage } from "../paylink/linkRecords"

export const GROUP_RECORDS_KEY = "groups.v1"
/** Ids of groups this device left, so the invite rail cannot bring one back. */
export const LEFT_GROUPS_KEY = "groups.left.v1"

/** Mirrors the wire's roster ceiling: an expense can be split across the whole roster. */
export const MAX_GROUP_MEMBERS = 10

export interface GroupMember {
  /** Normalized, no leading `@`. The ledger's identity for this member. */
  tag: string
  /** Display name from the contact book, when there is one. */
  name?: string
  /** The account they stated on joining; settlement pays this, never a stale contact row. */
  address?: string
  /** Pot-signing pubkey (`0x` + 128 hex) — what their entries are verified against. */
  signerPubkey?: string
  /** When this device first learned their key from their join. Local, never announced. */
  joinedAt?: number
}

export interface GroupRecord {
  /** The creator's draft id, reused by every device so all of them derive the same group. */
  groupId: string
  name?: string
  /** Slot 0 is the creator. */
  members: GroupMember[]
  /** Whether this browser started the group or was invited to it. */
  role: "created" | "joined"
  createdAt: number
  /** When the creator closed setup. The group also opens once everyone has joined. */
  openedAt?: number
}

const TAG = /^[a-z0-9_-]{1,64}$/
const PUBKEY = /^0x[0-9a-f]{128}$/
const ADDRESS = /^0x[0-9a-f]{64}$/

/** The one spelling of a tag the store and the ledger arithmetic agree on. */
export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^@+/, "").trim().toLowerCase()
}

function decodeMember(value: unknown): GroupMember | null {
  if (!value || typeof value !== "object") return null
  const r = value as Partial<GroupMember>
  if (typeof r.tag !== "string") return null
  const tag = normalizeTag(r.tag)
  if (!TAG.test(tag)) return null
  const pubkey = typeof r.signerPubkey === "string" ? r.signerPubkey.toLowerCase() : undefined
  const address = typeof r.address === "string" ? r.address.toLowerCase() : undefined
  return {
    tag,
    ...(typeof r.name === "string" && r.name !== "" ? { name: r.name } : {}),
    ...(address && ADDRESS.test(address) ? { address } : {}),
    ...(pubkey && PUBKEY.test(pubkey) ? { signerPubkey: pubkey } : {}),
    ...(typeof r.joinedAt === "number" && Number.isFinite(r.joinedAt)
      ? { joinedAt: r.joinedAt }
      : {}),
  }
}

function decodeGroup(value: unknown): GroupRecord | null {
  if (!value || typeof value !== "object") return null
  const r = value as Partial<GroupRecord>
  if (typeof r.groupId !== "string" || r.groupId === "") return null
  if (r.role !== "created" && r.role !== "joined") return null
  if (typeof r.createdAt !== "number" || !Number.isFinite(r.createdAt)) return null
  if (!Array.isArray(r.members) || r.members.length === 0) return null
  const members = r.members.map(decodeMember)
  // A half-decodable roster is worse than none: the balances would silently exclude somebody.
  if (members.some((m) => m === null)) return null
  const deduped: GroupMember[] = []
  for (const member of members as GroupMember[]) {
    if (!deduped.some((m) => m.tag === member.tag)) deduped.push(member)
  }
  if (deduped.length > MAX_GROUP_MEMBERS) return null
  return {
    groupId: r.groupId,
    ...(typeof r.name === "string" && r.name !== "" ? { name: r.name } : {}),
    members: deduped,
    role: r.role,
    createdAt: r.createdAt,
    ...(typeof r.openedAt === "number" && Number.isFinite(r.openedAt)
      ? { openedAt: r.openedAt }
      : {}),
  }
}

/** Newest first. Anything malformed reads as an empty list. */
export function listGroups(storage: DraftStorage): GroupRecord[] {
  const raw = storage.getItem(GROUP_RECORDS_KEY)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const rows: GroupRecord[] = []
    for (const value of parsed) {
      const row = decodeGroup(value)
      if (row && !rows.some((r) => r.groupId === row.groupId)) rows.push(row)
    }
    return rows.sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

export function loadGroup(storage: DraftStorage, groupId: string): GroupRecord | null {
  return listGroups(storage).find((g) => g.groupId === groupId) ?? null
}

function write(storage: DraftStorage, rows: GroupRecord[]): void {
  storage.setItem(GROUP_RECORDS_KEY, JSON.stringify(rows))
}

/**
 * Insert or merge one group, keyed by id. An existing record keeps its `createdAt` and its
 * `"created"` role, and its roster is merged member by member — a later announcement that has
 * learned somebody's signing key must not erase what this device already knew about the others.
 * A group this device left is not written back.
 */
export function rememberGroup(
  storage: DraftStorage,
  record: Omit<GroupRecord, "createdAt"> & { createdAt?: number },
  now: number = Date.now(),
): GroupRecord {
  const rows = listGroups(storage)
  const existing = rows.find((g) => g.groupId === record.groupId)
  const members: GroupMember[] = []
  for (const member of record.members) {
    const tag = normalizeTag(member.tag)
    if (!TAG.test(tag) || members.some((m) => m.tag === tag)) continue
    const prior = existing?.members.find((m) => m.tag === tag)
    members.push({
      tag,
      ...(member.name ?? prior?.name ? { name: member.name ?? prior?.name } : {}),
      ...(member.address ?? prior?.address ? { address: member.address ?? prior?.address } : {}),
      ...(member.signerPubkey ?? prior?.signerPubkey
        ? { signerPubkey: member.signerPubkey ?? prior?.signerPubkey }
        : {}),
      ...(prior?.joinedAt ?? member.joinedAt
        ? { joinedAt: prior?.joinedAt ?? member.joinedAt }
        : {}),
    })
  }
  const merged: GroupRecord = {
    groupId: record.groupId,
    ...(record.name ?? existing?.name ? { name: record.name ?? existing?.name } : {}),
    members: members.slice(0, MAX_GROUP_MEMBERS),
    role: existing?.role === "created" ? "created" : record.role,
    createdAt: existing?.createdAt ?? record.createdAt ?? now,
    ...(existing?.openedAt ?? record.openedAt
      ? { openedAt: existing?.openedAt ?? record.openedAt }
      : {}),
  }
  if (!hasLeftGroup(storage, record.groupId)) {
    write(storage, [merged, ...rows.filter((g) => g.groupId !== record.groupId)])
  }
  return merged
}

/** Fill in what one member's join delivered, leaving the rest of the roster untouched. */
export function noteGroupMember(
  storage: DraftStorage,
  groupId: string,
  member: GroupMember,
  now: number = Date.now(),
): GroupRecord | null {
  const existing = loadGroup(storage, groupId)
  if (!existing) return null
  const tag = normalizeTag(member.tag)
  const joined = (prior?: GroupMember): GroupMember => ({
    ...prior,
    ...member,
    tag,
    ...(member.signerPubkey ? { joinedAt: prior?.joinedAt ?? now } : {}),
  })
  const members = existing.members.some((m) => m.tag === tag)
    ? existing.members.map((m) => (m.tag === tag ? joined(m) : m))
    : [...existing.members, joined()]
  return rememberGroup(storage, { ...existing, members })
}

/** Close setup. The roster is already fixed; this only stops the setup step showing. */
export function openGroup(storage: DraftStorage, groupId: string, now: number = Date.now()): void {
  const existing = loadGroup(storage, groupId)
  if (!existing || existing.openedAt !== undefined) return
  rememberGroup(storage, { ...existing, openedAt: now })
}

function leftGroups(storage: DraftStorage): string[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(LEFT_GROUPS_KEY) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []
  } catch {
    return []
  }
}

export function hasLeftGroup(storage: DraftStorage, groupId: string): boolean {
  return leftGroups(storage).includes(groupId)
}

/** Leave a group on this device. Later roster announcements for it are ignored. */
export function forgetGroup(storage: DraftStorage, groupId: string): void {
  write(
    storage,
    listGroups(storage).filter((g) => g.groupId !== groupId),
  )
  if (!hasLeftGroup(storage, groupId)) {
    storage.setItem(LEFT_GROUPS_KEY, JSON.stringify([...leftGroups(storage), groupId]))
  }
}

/** Roster tags in slot order — the input `groupNets` and the settlement plan take. */
export function rosterTags(group: Pick<GroupRecord, "members">): string[] {
  return group.members.map((m) => m.tag)
}

/** What to call a member on screen: their contact name, else their tag. */
export function memberLabel(member: GroupMember | undefined, tag: string): string {
  return member?.name ?? `@${tag}`
}
