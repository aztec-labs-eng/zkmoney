/**
 * What a group says in the Groups & Links list. A group holds no money, so a pooled total would be
 * a lie — the useful line is the viewer's own position in it: "Ski trip · you owe $15".
 *
 * Pure so vitest covers it without storage. A ledger that will not total (the roster and the
 * entries disagree) says so rather than showing a plausible balance.
 */
import { groupNets, type GroupLedgerView } from "@obsidion/front-core"
import { myBalanceLine } from "./balanceRows"
import { rosterTags, type GroupRecord } from "./groupStore"

export interface GroupRow {
  groupId: string
  title: string
  /** `"you owe $15"`, `"you are settled up"`, or the reason nothing can be said. */
  detail: string
  memberCount: number
  createdAt: number
}

export function groupRow(
  group: GroupRecord,
  ledger: GroupLedgerView | undefined,
  decimals: number,
  myTag: string,
): GroupRow {
  const base = {
    groupId: group.groupId,
    title: group.name ?? "Group",
    memberCount: group.members.length,
    createdAt: group.createdAt,
  }
  if (!ledger) return { ...base, detail: `${group.members.length} members` }
  if (ledger.expenses.length === 0) return { ...base, detail: "nothing added yet" }
  try {
    const nets = groupNets(ledger.expenses, rosterTags(group), ledger.settled)
    return { ...base, detail: myBalanceLine(nets, decimals, myTag) ?? "you are settled up" }
  } catch {
    return { ...base, detail: "these costs don't add up" }
  }
}
