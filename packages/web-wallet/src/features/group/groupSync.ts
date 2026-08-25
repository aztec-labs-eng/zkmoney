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
 * Everything here is peer-supplied, so nothing throws: a row whose link is not a manifest is
 * skipped, and a manifest that will not parse is dropped on its own.
 */
import type { PaymentRequest } from "@obsidion/front-core"
import type { GroupLedgerRoster, GroupRosterResolver } from "@obsidion/front-core"
import type { DraftStorage } from "../paylink/linkRecords"
import { parsePotInviteRequestId } from "../paylink/potDraft"
import { manifestFromUrl, type GroupManifest } from "./groupManifest"
import {
  listGroups,
  loadGroup,
  noteGroupMember,
  rememberGroup,
  type GroupRecord,
} from "./groupStore"

/** Every group manifest carried by a stored request row, oldest first so newer ones win the merge. */
export function manifestsFromRequests(rows: PaymentRequest[]): GroupManifest[] {
  return [...rows]
    .sort((a, b) => a.createdAt - b.createdAt)
    .flatMap((row) => {
      const manifest = row.link ? manifestFromUrl(row.link) : null
      return manifest ? [manifest] : []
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
 * been told yet keeps an empty slot: their entries are dropped until the creator's next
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
