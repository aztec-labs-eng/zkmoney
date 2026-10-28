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
  checkPotPayout,
  GroupLedgerStore,
  memberSettlementEdges,
  sanitizeGroupMessage,
  settlementRoundId,
  signExpense,
  signMessage,
  signGroupPotEntry,
  signNudge,
  signReaction,
  signSettledEdge,
  signSettlementRound,
  signVoid,
  verifySettlementPlan,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupLedgerView,
  type GroupMessage,
  type GroupNudge,
  type GroupPot,
  type GroupReaction,
  type GroupReactionSymbol,
  type GroupSettledEdge,
  type GroupSettlementRound,
  type MemberSettlementEdge,
  type PotPayoutEvidence,
} from "@obsidion/front-core"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import {
  broadcastExpense,
  broadcastGroupPot,
  broadcastMessage,
  broadcastNudge,
  broadcastReaction,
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

/** Post one chat line. Empty after sanitizing is refused here, before anything is signed. */
export async function sendMessage(
  group: GroupRecord,
  myTag: string,
  text: string,
): Promise<{ message: GroupMessage; deliveries: GroupDelivery[] }> {
  const clean = sanitizeGroupMessage(text)
  if (!clean) throw new Error("message is empty")
  const masterSecret = await requireMasterSecret()
  const draft = {
    groupId: group.groupId,
    id: crypto.randomUUID(),
    text: clean,
    sentBy: myTag,
    sentAt: Date.now(),
  }
  const message: GroupMessage = { ...draft, signature: await signMessage(masterSecret, draft) }
  await ledgerStore().addMessage(group.groupId, message)
  const deliveries = await broadcastMessage(otherMembers(rosterTags(group), myTag), message)
  return { message, deliveries }
}

/** Add or take back one reaction on one feed item. */
export async function setReaction(
  group: GroupRecord,
  myTag: string,
  targetId: string,
  symbol: GroupReactionSymbol,
  action: "add" | "remove",
): Promise<{ reaction: GroupReaction; deliveries: GroupDelivery[] }> {
  const masterSecret = await requireMasterSecret()
  const draft = {
    groupId: group.groupId,
    targetId,
    symbol,
    action,
    reactedBy: myTag,
    reactedAt: Date.now(),
  }
  const reaction: GroupReaction = { ...draft, signature: await signReaction(masterSecret, draft) }
  await ledgerStore().addReaction(group.groupId, reaction)
  const deliveries = await broadcastReaction(otherMembers(rosterTags(group), myTag), reaction)
  return { reaction, deliveries }
}

/** Ask one member to settle up. Goes to the whole group so every feed shows it. */
export async function sendNudge(
  group: GroupRecord,
  myTag: string,
  toTag: string,
  amount?: bigint,
): Promise<{ nudge: GroupNudge; deliveries: GroupDelivery[] }> {
  if (toTag === myTag) throw new Error("you can't nudge yourself")
  const masterSecret = await requireMasterSecret()
  const draft = {
    groupId: group.groupId,
    id: crypto.randomUUID(),
    fromTag: myTag,
    toTag,
    ...(amount !== undefined && amount > 0n ? { amount } : {}),
    nudgedAt: Date.now(),
  }
  const nudge: GroupNudge = { ...draft, signature: await signNudge(masterSecret, draft) }
  await ledgerStore().addNudge(group.groupId, nudge)
  const deliveries = await broadcastNudge(otherMembers(rosterTags(group), myTag), nudge)
  return { nudge, deliveries }
}

/** Attach a pot started in this group and send its link to the other members. */
export async function announceGroupPot(
  group: GroupRecord,
  myTag: string,
  pot: { potFragment: string; name?: string },
): Promise<{ pot: GroupPot; deliveries: GroupDelivery[] }> {
  const masterSecret = await requireMasterSecret()
  const draft = {
    groupId: group.groupId,
    potFragment: pot.potFragment,
    ...(pot.name ? { name: pot.name } : {}),
    by: myTag,
    startedAt: Date.now(),
  }
  const entry: GroupPot = { ...draft, signature: await signGroupPotEntry(masterSecret, draft) }
  await ledgerStore().addPot(group.groupId, entry)
  const deliveries = await broadcastGroupPot(otherMembers(rosterTags(group), myTag), entry)
  return { pot: entry, deliveries }
}

/**
 * Record the tab's debts as paid by a pot payout that settled them, one edge per debt, and tell
 * the others. Refuses when the payout no longer matches this device's ledger, so nothing is marked
 * paid that the payout did not cover.
 */
export async function announcePayoutSettlement(
  group: GroupRecord,
  myTag: string,
  payout: PotPayoutEvidence,
  txHash: string,
): Promise<GroupSettledEdge[]> {
  const ledger = await ledgerStore().list(group.groupId)
  const checked = checkPotPayout(payout, {
    groupId: group.groupId,
    roster: rosterTags(group),
    expenses: ledger.expenses,
    settled: ledger.settled.filter((edge) => edge.round !== payout.round),
  })
  if (!checked.ok) throw new Error(`the payout did not settle the tab: ${checked.reason}`)
  const masterSecret = await requireMasterSecret()
  const others = otherMembers(rosterTags(group), myTag)
  const out: GroupSettledEdge[] = []
  for (const edge of checked.plan.edges) {
    const draft = { groupId: group.groupId, ...edge, txHash }
    const settled = {
      ...draft,
      signature: await signSettledEdge(masterSecret, draft),
      round: payout.round,
      settledAt: Date.now(),
    }
    await ledgerStore().addSettledEdge(group.groupId, settled)
    await broadcastSettledEdge(others, settled, myTag)
    out.push(settled)
  }
  return out
}
