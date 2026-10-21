/**
 * How a group reaches a device that did not create it. The creator states the roster; it rides the
 * `link` field of the invite rail, so a group needs no new message type and no new receiver — the
 * rows are already in `RequestStorage` by the time this reads them.
 *
 * Two moments carry a manifest: the invite (tags only — nobody has joined yet) and the roster
 * announcement the creator sends as joins deliver signing keys. Both merge into the same record by
 * group id, so a device that has learned one member's key never loses it to a later announcement
 * that has not.
 *
 * The creator's own other devices learn the group from the copies of those same messages, which
 * XMTP delivers to every installation of the sender's inbox (`rememberOwnGroupMessage`).
 *
 * Everything here is peer-supplied, so nothing throws: a row whose link is not a manifest is
 * skipped, and a manifest that will not parse is dropped on its own.
 */
import type {
  GroupLedgerRoster,
  GroupRosterResolver,
  IncomingRequestInput,
  PaymentRequest,
  RequestStorage,
} from "@obsidion/front-core"
import type { DraftStorage } from "../paylink/linkRecords"
import { parsePotInviteRequestId } from "../paylink/potDraft"
import { groupInviteRow } from "./groupInvites"
import { manifestFromUrl, type GroupManifest } from "./groupManifest"
import {
  MAX_GROUP_MEMBERS,
  hasLeftGroup,
  listGroups,
  loadGroup,
  normalizeTag,
  noteGroupMember,
  rememberGroup,
  type GroupMember,
  type GroupRecord,
} from "./groupStore"

/**
 * Every group manifest carried by a stored request row, oldest first so newer ones win the merge. Only
 * the creator (slot 0) states a roster, so a manifest from anyone else is dropped.
 */
export function manifestsFromRequests(rows: PaymentRequest[]): GroupManifest[] {
  return [...rows]
    .sort((a, b) => a.createdAt - b.createdAt)
    .flatMap((row) => {
      const manifest = row.link ? manifestFromUrl(row.link) : null
      return manifest && manifest.members[0]?.tag === normalizeTag(row.contactTag) ? [manifest] : []
    })
}

/**
 * Materialise every group this device has been told about. Returns the records as they now stand.
 * A group this browser created keeps its `"created"` role through the merge.
 */
export function syncGroupsFromRequests(
  storage: DraftStorage,
  rows: PaymentRequest[],
): GroupRecord[] {
  for (const manifest of manifestsFromRequests(rows)) {
    rememberGroup(storage, {
      groupId: manifest.groupId,
      ...(manifest.name ? { name: manifest.name } : {}),
      members: manifest.members,
      role: "joined",
    })
  }
  return listGroups(storage)
}

/**
 * A group invite or roster announcement this wallet sent from another of its devices. Only the
 * creator states a roster, in slot 0, so one that does not put this wallet there adds nothing. The
 * group is held as created and only gains members; an invite also writes the outgoing row that the
 * member's join flips. `null` when it adds nothing.
 */
export async function rememberOwnGroupMessage(
  storage: DraftStorage,
  store: Pick<RequestStorage, "addIfAbsent">,
  input: IncomingRequestInput,
): Promise<{ inserted: boolean } | null> {
  const manifest = input.link ? manifestFromUrl(input.link) : null
  const me = normalizeTag(input.requesterTag)
  if (!manifest || manifest.members[0]?.tag !== me || hasLeftGroup(storage, manifest.groupId)) {
    return null
  }
  const changed = mergeOwnGroup(storage, manifest)
  const invited = input.invite === "split-pot" ? parsePotInviteRequestId(input.requestId) : null
  const member =
    invited?.draftId === manifest.groupId
      ? manifest.members.find((m) => m.tag !== me && m.tag === normalizeTag(invited.tag))
      : undefined
  if (!member) return { inserted: changed }
  const { inserted } = await store.addIfAbsent(
    groupInviteRow(manifest.groupId, member, input.networkId, input.decimals, input.potName),
  )
  return { inserted: changed || inserted }
}

/** What this device knows of a member wins; the manifest only fills gaps. */
function fill(known: GroupMember, stated: GroupMember): GroupMember {
  const address = known.address ?? stated.address
  const signerPubkey = known.signerPubkey ?? stated.signerPubkey
  return {
    tag: known.tag,
    ...(known.name ? { name: known.name } : {}),
    ...(address ? { address } : {}),
    ...(signerPubkey ? { signerPubkey } : {}),
    ...(known.joinedAt !== undefined ? { joinedAt: known.joinedAt } : {}),
  }
}

/** Never drops a member: an older invite replayed after a newer roster must not lose a joiner. */
function mergeOwnGroup(storage: DraftStorage, manifest: GroupManifest): boolean {
  const existing = loadGroup(storage, manifest.groupId)
  const members = (existing?.members ?? []).map((known) => {
    const stated = manifest.members.find((m) => m.tag === known.tag)
    return stated ? fill(known, stated) : known
  })
  for (const stated of manifest.members) {
    if (!members.some((m) => m.tag === stated.tag)) members.push(stated)
  }
  members.splice(MAX_GROUP_MEMBERS)
  const name = existing?.name ?? manifest.name
  if (
    existing?.role === "created" &&
    existing.name === name &&
    JSON.stringify(existing.members) === JSON.stringify(members)
  ) {
    return false
  }
  rememberGroup(storage, {
    groupId: manifest.groupId,
    ...(name ? { name } : {}),
    members,
    role: "created",
  })
  return true
}

/**
 * Joins that landed on a group this browser created, applied to its roster. Only the joiner can
 * state the account they joined with, so their own signal is what is seated — a stale contact entry
 * would seat them under an address they cannot prove.
 *
 * Returns the groups that changed, which is what the creator re-announces.
 */
export function applyGroupJoins(storage: DraftStorage, rows: PaymentRequest[]): GroupRecord[] {
  const touched = new Map<string, GroupRecord>()
  for (const row of rows) {
    if (row.direction !== "outgoing" || row.invite !== "split-pot") continue
    if (row.status !== "accepted" || !row.signingPubkey) continue
    const parsed = parsePotInviteRequestId(row.id)
    if (!parsed) continue
    const group = loadGroup(storage, parsed.draftId)
    if (!group || group.role !== "created") continue
    const updated = noteGroupMember(storage, parsed.draftId, {
      tag: row.contactTag,
      signerPubkey: row.signingPubkey,
      ...(row.joinerL2Address ? { address: row.joinerL2Address } : {}),
    })
    if (updated) touched.set(updated.groupId, updated)
  }
  return [...touched.values()]
}

/**
 * The roster the ledger ingest verifies against. A member whose signing key this device has not
 * been told yet keeps an empty slot: their entries are parked until the creator's next
 * announcement carries it, which is the fail-closed answer.
 */
export function createGroupRosterResolver(storage: DraftStorage): GroupRosterResolver {
  return {
    async resolveGroupRoster(groupId: string): Promise<GroupLedgerRoster | null> {
      const group = loadGroup(storage, groupId)
      if (!group) return null
      return {
        memberTags: group.members.map((m) => m.tag),
        signerPubkeys: group.members.map((m) => m.signerPubkey ?? ""),
        memberAddresses: group.members.map((m) => m.address),
      }
    },
  }
}
