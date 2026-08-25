/**
 * The web side of a group's ledger: sign locally, store locally, then tell the other members.
 *
 * Order matters. The entry is signed and written before anything goes out, so a device that
 * records a cost with messaging down still holds it and still totals correctly; the others catch
 * up when it is re-sent. Nothing here touches the chain — money moves once, at settle-up, over the
 * ordinary transfer rail.
 */
import {
  buildSettlementPlan,
  GroupLedgerStore,
  memberSettlementEdges,
  settlementRoundId,
  signExpense,
  signSettledEdge,
  signSettlementRound,
  signVoid,
  verifySettlementPlan,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupLedgerView,
  type GroupSettledEdge,
  type GroupSettlementRound,
  type MemberSettlementEdge,
} from "@obsidion/front-core"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import {
  broadcastExpense,
  broadcastSettledEdge,
  broadcastSettlementRound,
  broadcastVoid,
  otherMembers,
  type GroupDelivery,
} from "./groupBroadcast"
import { rosterTags, type GroupRecord } from "./groupStore"
import type { UnsignedExpense } from "./expenseForm"

export function ledgerStore(): GroupLedgerStore {
  return GroupLedgerStore.get(webStorage)
}

async function requireMasterSecret() {
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked. Unlock to use this group")
  return masterSecret
}

/** Record one real-world cost: sign it, store it, tell the others. */
export async function addExpense(
  group: GroupRecord,
  myTag: string,
  draft: UnsignedExpense,
): Promise<{ expense: GroupExpense; deliveries: GroupDelivery[] }> {
  const masterSecret = await requireMasterSecret()
  const expense: GroupExpense = { ...draft, signature: await signExpense(masterSecret, draft) }
  await ledgerStore().addExpense(group.groupId, expense)
  const deliveries = await broadcastExpense(otherMembers(rosterTags(group), myTag), expense)
  return { expense, deliveries }
}

/** Retract one of your own entries. Nobody else's void counts, so this refuses early. */
export async function voidExpense(
  group: GroupRecord,
  myTag: string,
  expense: GroupExpense,
): Promise<{ entry: GroupExpenseVoid; deliveries: GroupDelivery[] }> {
  if (expense.recordedBy !== myTag) throw new Error("only the person who added this can remove it")
  const masterSecret = await requireMasterSecret()
  const draft = { groupId: group.groupId, expenseId: expense.id, recordedBy: myTag }
  const entry: GroupExpenseVoid = {
    ...draft,
    signature: await signVoid(masterSecret, draft),
    voidedAt: Date.now(),
  }
  await ledgerStore().addVoid(group.groupId, entry)
  const deliveries = await broadcastVoid(otherMembers(rosterTags(group), myTag), entry)
  return { entry, deliveries }
}

/**
 * Propose the settle-up round this ledger implies: one signature over the whole edge list, one
 * message. Every other device recomputes the same plan and refuses a round that disagrees, which
 * is what stops a member proposing a settlement in their own favour.
 */
export async function proposeSettlement(
  group: GroupRecord,
  myTag: string,
  ledger: GroupLedgerView,
): Promise<{ round: GroupSettlementRound; deliveries: GroupDelivery[] }> {
  const plan = buildSettlementPlan({
    groupId: group.groupId,
    roster: rosterTags(group),
    expenses: ledger.expenses,
    settled: ledger.settled,
  })
  if (plan.edges.length === 0) throw new Error("everyone is already square")
  const masterSecret = await requireMasterSecret()
  const draft = {
    groupId: group.groupId,
    round: plan.round,
    edges: plan.edges,
    proposedBy: myTag,
    proposedAt: Date.now(),
  }
  const round: GroupSettlementRound = {
    ...draft,
    signature: await signSettlementRound(masterSecret, draft),
  }
  await ledgerStore().addRound(group.groupId, round)
  const deliveries = await broadcastSettlementRound(otherMembers(rosterTags(group), myTag), round)
  return { round, deliveries }
}

/** Mark one edge of a round paid, with the transfer that cleared it, and tell the others. */
export async function announceSettledEdge(
  group: GroupRecord,
  myTag: string,
  edge: { round: string; toTag: string; amount: bigint; txHash: string },
): Promise<{ settled: GroupSettledEdge; deliveries: GroupDelivery[] }> {
  const masterSecret = await requireMasterSecret()
  const draft = {
    groupId: group.groupId,
    fromTag: myTag,
    toTag: edge.toTag,
    amount: edge.amount,
    txHash: edge.txHash,
  }
  const settled: GroupSettledEdge & { signature: string; round: string } = {
    ...draft,
    signature: await signSettledEdge(masterSecret, draft),
    round: edge.round,
    settledAt: Date.now(),
  }
  await ledgerStore().addSettledEdge(group.groupId, settled)
  const deliveries = await broadcastSettledEdge(otherMembers(rosterTags(group), myTag), settled)
  return { settled, deliveries }
}

/**
 * The round this device is settling, and the viewer's own side of it. A round is only shown once it
 * still matches what this device's ledger implies — a stale one (somebody added a cost after it was
 * proposed) is surfaced as a refusal rather than a demand for the wrong money.
 *
 * It is checked against the ledger as it stood when the round went out, so the round's own paid
 * edges do not invalidate it: paying the first of two transfers must not turn the second into a
 * refusal. A round every edge of which is paid is done, and drops out.
 */
export function liveRound(
  group: GroupRecord,
  myTag: string,
  ledger: GroupLedgerView,
):
  | { round: GroupSettlementRound; edges: MemberSettlementEdge[]; refusal?: undefined }
  | { round: GroupSettlementRound; edges?: undefined; refusal: string }
  | undefined {
  const round = ledger.rounds[ledger.rounds.length - 1]
  if (!round) return undefined
  const own = ledger.settled.filter((edge) => edge.round === round.round)
  if (round.edges.length > 0 && round.edges.every((edge) => isPaid(edge, own))) return undefined

  const verdict = verifySettlementPlan(round, {
    groupId: group.groupId,
    roster: rosterTags(group),
    expenses: ledger.expenses,
    settled: ledger.settled.filter((edge) => edge.round !== round.round),
  })
  if (!verdict.ok) return { round, refusal: verdict.reason }
  return { round, edges: memberSettlementEdges(round, myTag, ledger.settled) }
}

function isPaid(edge: { fromTag: string; toTag: string }, settled: GroupSettledEdge[]): boolean {
  return settled.some((s) => s.fromTag === edge.fromTag && s.toTag === edge.toTag)
}

/** The id the round this ledger implies would carry — what a proposal is deduped against. */
export function pendingRoundId(group: GroupRecord, ledger: GroupLedgerView): string {
  return settlementRoundId({
    groupId: group.groupId,
    roster: rosterTags(group),
    expenses: ledger.expenses,
    settled: ledger.settled,
  })
}
