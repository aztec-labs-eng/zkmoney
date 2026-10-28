/**
 * Pots started inside a group, and settling the group's tab inside a pot payout.
 *
 * A payout that settles the tab pays each member their share plus their net on the tab: a member
 * owed gets more, a member who owes gets less, and the total does not change. The debts it clears
 * are the same edges an ordinary settle-up would pay, recorded with the payout's tx hash. Every
 * device rechecks those edges against its own ledger and the approved payout, so nobody can mark a
 * debt paid that the payout did not cover.
 */

import { decodePaylinkInline, encodePotPubkey } from "@obsidion/sdk"
import {
  normalizeGroupTag,
  type GroupPot,
  type GroupSettledEdge,
  type MemberNet,
} from "./ledgerTypes.js"
import {
  buildSettlementPlan,
  type GroupSettlementPlan,
  type SettlementLedgerState,
  type SettlementPlanVerdict,
} from "./settlementPlan.js"

/** The group's roster as the pot check reads it; key and address slots this device lacks are skipped. */
export interface GroupPotRoster {
  memberTags: string[]
  signerPubkeys?: (string | undefined)[]
  memberAddresses?: (string | undefined)[]
}

/**
 * Why a pot announcement does not belong to this group, or null. Each slot's address and pot key must
 * be the group's for its tag, so a tag cannot front someone else's account.
 */
export function groupPotProblem(pot: GroupPot, group: GroupPotRoster): string | null {
  let params
  try {
    params = decodePaylinkInline(pot.potFragment)
  } catch {
    return "not a pot link"
  }
  if (params.paylinkType !== "paylinkSplit") return "not a pot link"
  if (params.potGroupId !== pot.groupId) return "pot is for another group"
  const roster = group.memberTags.map(normalizeGroupTag)
  const members = params.members ?? []
  const tags = (params.memberTags ?? []).map(normalizeGroupTag)
  if (tags.length !== members.length) return "pot names no member tags"
  for (const [i, tag] of tags.entries()) {
    const at = roster.indexOf(tag)
    if (at < 0) return "pot has someone outside the group"
    const address = group.memberAddresses?.[at]
    if (address && address.toLowerCase() !== members[i]!.toString().toLowerCase()) {
      return `slot ${i} is not @${tag}'s account`
    }
    const key = group.signerPubkeys?.[at]
    const potKey = params.signerPubkeys?.[i]
    if (key && (!potKey || key.toLowerCase() !== encodePotPubkey(potKey).toLowerCase())) {
      return `slot ${i} is not @${tag}'s pot key`
    }
  }
  if (!tags.includes(normalizeGroupTag(pot.by))) return "starter is not in the pot"
  return null
}

export type TabPayout =
  | { ok: true; shares: bigint[] }
  /** A member owes more on the tab than their share of the payout. */
  | { ok: false; problem: "short"; tag: string; share: bigint; owes: bigint }
  /** A member with a balance on the tab is not in the pot. */
  | { ok: false; problem: "outside"; tag: string }

function netByTag(nets: MemberNet[]): Map<string, bigint> {
  return new Map(nets.map((n) => [normalizeGroupTag(n.tag), n.net]))
}

/**
 * Each pot member's share with their tab net folded in, in pot slot order. Refused when any share
 * would go negative, or when someone with a balance is not in the pot to take or give it.
 */
export function settleTabInPayout(base: bigint[], potTags: string[], nets: MemberNet[]): TabPayout {
  const inPot = new Set(potTags.map(normalizeGroupTag))
  const outside = nets.find((n) => n.net !== 0n && !inPot.has(normalizeGroupTag(n.tag)))
  if (outside) return { ok: false, problem: "outside", tag: normalizeGroupTag(outside.tag) }
  const byTag = netByTag(nets)
  const shares: bigint[] = []
  for (let i = 0; i < base.length; i++) {
    const tag = normalizeGroupTag(potTags[i])
    const net = byTag.get(tag) ?? 0n
    const share = base[i] + net
    if (share < 0n) return { ok: false, problem: "short", tag, share: base[i], owes: -net }
    shares.push(share)
  }
  return { ok: true, shares }
}

/** An approved pot payout that settles a round of a group's tab, as this device holds it. */
export interface PotPayoutEvidence {
  /** The round its settle binding names. */
  round: string
  /** The pot roster's tags, in slot order. */
  memberTags: string[]
  /** Its shares, in slot order. */
  shares: bigint[]
}

/**
 * Whether an approved payout settles the tab this device's ledger implies: it names that plan's
 * round and pays every member owed at least what the tab owes them. Returns the plan it settles.
 */
export function checkPotPayout(
  payout: PotPayoutEvidence,
  state: SettlementLedgerState,
): { ok: true; plan: GroupSettlementPlan } | { ok: false; reason: string } {
  let plan: GroupSettlementPlan
  try {
    plan = buildSettlementPlan(state)
  } catch (cause) {
    return { ok: false, reason: `ledger does not total: ${String(cause)}` }
  }
  if (plan.round !== payout.round) {
    return { ok: false, reason: "payout was proposed against a different ledger" }
  }
  const tags = payout.memberTags.map(normalizeGroupTag)
  for (const net of plan.nets) {
    if (net.net === 0n) continue
    const slot = tags.indexOf(normalizeGroupTag(net.tag))
    if (slot < 0) return { ok: false, reason: `${net.tag} is not in the pot` }
    if (net.net > 0n && (payout.shares[slot] ?? 0n) < net.net) {
      return { ok: false, reason: `the payout does not cover what ${net.tag} is owed` }
    }
  }
  return { ok: true, plan }
}

/**
 * Whether a paid edge was settled by a pot payout: an approved payout passes `checkPotPayout`
 * against this device's own ledger, and its plan calls for this edge at this amount.
 */
export function verifyPotPayoutEdge(
  edge: Pick<GroupSettledEdge, "fromTag" | "toTag" | "amount" | "round">,
  payouts: PotPayoutEvidence[],
  state: SettlementLedgerState,
): SettlementPlanVerdict {
  if (!edge.round) return { ok: false, reason: "edge names no round" }
  const matching = payouts.filter((p) => p.round === edge.round)
  if (matching.length === 0) return { ok: false, reason: "no approved payout settles this round" }
  const from = normalizeGroupTag(edge.fromTag)
  const to = normalizeGroupTag(edge.toTag)
  for (const payout of matching) {
    const checked = checkPotPayout(payout, state)
    if (!checked.ok) return checked
    const called = checked.plan.edges.some(
      (e) =>
        normalizeGroupTag(e.fromTag) === from &&
        normalizeGroupTag(e.toTag) === to &&
        e.amount === edge.amount,
    )
    if (!called) return { ok: false, reason: "settlement edges do not match the ledger" }
  }
  return { ok: true }
}
