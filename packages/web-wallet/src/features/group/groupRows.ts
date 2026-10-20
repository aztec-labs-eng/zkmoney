/**
 * What a group says in the Groups list. A group holds no money, so a pooled total would be a lie:
 * the useful figure is the viewer's own position in it.
 *
 * Pure so vitest covers it without storage. A ledger that will not total (the roster and the
 * entries disagree) says so rather than showing a plausible balance.
 */
import { groupNets, type GroupLedgerView } from "@obsidion/front-core"
import { myBalance, plural, type BalanceTone } from "./balanceRows"
import { rosterTags, type GroupRecord } from "./groupStore"

export interface GroupRow {
  groupId: string
  title: string
  /** `"4 members · 3 costs"`, or `"4 members · 1 pot"` for a pot the row has no strip for. */
  sub: string
  /** The viewer's position, absent while the ledger has not been read. */
  balance?: { text: string; tone: BalanceTone | "pink" }
  memberCount: number
  createdAt: number
}

export function groupRow(
  group: GroupRecord,
  ledger: GroupLedgerView | undefined,
  decimals: number,
  myTag: string,
  potUnshown = false,
): GroupRow {
  const costs = ledger?.expenses.length ?? 0
  const sub = [
    plural(group.members.length, "member"),
    ...(potUnshown ? ["1 pot"] : costs > 0 ? [plural(costs, "cost")] : []),
  ].join(" · ")
  const base = {
    groupId: group.groupId,
    title: group.name ?? "Group",
    sub,
    memberCount: group.members.length,
    createdAt: group.createdAt,
  }
  if (!ledger) return base
  try {
    const balance = myBalance(
      groupNets(ledger.expenses, rosterTags(group), ledger.settled),
      decimals,
      myTag,
    )
    return balance ? { ...base, balance } : base
  } catch {
    return { ...base, balance: { text: "Doesn't add up", tone: "pink" } }
  }
}
