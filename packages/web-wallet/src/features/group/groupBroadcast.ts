/**
 * Fan-out of the group-ledger messages over XMTP. Every entry goes to every other member as a DM,
 * because the ledger is replicated per device — there is no escrow and no server holding the truth.
 *
 * The entry is already stored and signed locally before anything is sent. A member it does not
 * reach now gets it from the outbox once they can, so the caller's outcome per member is only
 * what went out at once.
 *
 * The content builders live in the sdk; this only routes and reports.
 */
import type { AztecPaymentRequestContent } from "@obsidion/sdk"
import {
  buildGroupExpense,
  buildGroupExpenseVoid,
  buildGroupMessage,
  buildGroupNudge,
  buildGroupPot,
  buildGroupReaction,
  buildGroupSettled,
  buildGroupSettlement,
} from "@obsidion/sdk"
import { getActiveNetworkId } from "@obsidion/front-core"
import type {
  GroupExpense,
  GroupExpenseVoid,
  GroupMessage,
  GroupNudge,
  GroupPot,
  GroupReaction,
  GroupSettledEdge,
  GroupSettlementRound,
} from "@obsidion/front-core"
import { sendOrQueue } from "./messageOutbox"

export interface GroupDelivery {
  tag: string
  delivered: boolean
}

/** Everyone in the roster except the sender. */
export function otherMembers(memberTags: string[], senderTag: string): string[] {
  return memberTags.filter((tag) => tag !== senderTag)
}

/** Send a built payload to each named member; queued for any it misses. Never throws. */
export function fanOut(
  tags: string[],
  content: AztecPaymentRequestContent,
  signature: string,
): Promise<GroupDelivery[]> {
  return sendOrQueue(signature, tags, content)
}

export function broadcastExpense(tags: string[], expense: GroupExpense): Promise<GroupDelivery[]> {
  return fanOut(
    tags,
    buildGroupExpense({
      groupId: expense.groupId,
      expenseId: expense.id,
      payerTag: expense.payerTag,
      description: expense.description,
      amountAtomic: expense.amount,
      between: expense.between,
      splitKind: expense.splitKind,
      ...(expense.weights ? { weights: expense.weights } : {}),
      recordedAt: expense.recordedAt,
      recordedBy: expense.recordedBy,
      signature: expense.signature,
    }),
    expense.signature,
  )
}

export function broadcastVoid(tags: string[], entry: GroupExpenseVoid): Promise<GroupDelivery[]> {
  return fanOut(
    tags,
    buildGroupExpenseVoid({
      groupId: entry.groupId,
      expenseId: entry.expenseId,
      recordedBy: entry.recordedBy,
      ...(entry.voidedAt !== undefined ? { voidedAt: entry.voidedAt } : {}),
      signature: entry.signature,
    }),
    entry.signature,
  )
}

/** One message for the whole round, never one per edge — receivers verify the plan as a unit. */
export function broadcastSettlementRound(
  tags: string[],
  round: GroupSettlementRound,
): Promise<GroupDelivery[]> {
  return fanOut(
    tags,
    buildGroupSettlement({
      groupId: round.groupId,
      round: round.round,
      edges: round.edges.map((edge) => ({
        fromTag: edge.fromTag,
        toTag: edge.toTag,
        amountAtomic: edge.amount,
      })),
      proposedBy: round.proposedBy,
      proposedAt: round.proposedAt,
      signature: round.signature,
    }),
    round.signature,
  )
}

/** `senderTag` defaults to the payer; a payout's runner announces edges it did not pay. */
export function broadcastSettledEdge(
  tags: string[],
  edge: GroupSettledEdge & { signature: string },
  senderTag?: string,
): Promise<GroupDelivery[]> {
  const networkId = getActiveNetworkId()
  return fanOut(
    tags,
    buildGroupSettled({
      groupId: edge.groupId,
      fromTag: edge.fromTag,
      toTag: edge.toTag,
      amountAtomic: edge.amount,
      txHash: edge.txHash,
      ...(edge.round ? { round: edge.round } : {}),
      ...(edge.settledAt !== undefined ? { settledAt: edge.settledAt } : {}),
      ...(networkId ? { networkId } : {}),
      ...(senderTag ? { senderTag } : {}),
      signature: edge.signature,
    }),
    edge.signature,
  )
}

export function broadcastMessage(tags: string[], message: GroupMessage): Promise<GroupDelivery[]> {
  return fanOut(
    tags,
    buildGroupMessage({
      groupId: message.groupId,
      messageId: message.id,
      text: message.text,
      sentBy: message.sentBy,
      sentAt: message.sentAt,
      signature: message.signature,
    }),
    message.signature,
  )
}

export function broadcastReaction(
  tags: string[],
  reaction: GroupReaction,
): Promise<GroupDelivery[]> {
  return fanOut(
    tags,
    buildGroupReaction({
      groupId: reaction.groupId,
      targetId: reaction.targetId,
      symbol: reaction.symbol,
      action: reaction.action,
      reactedBy: reaction.reactedBy,
      reactedAt: reaction.reactedAt,
      signature: reaction.signature,
    }),
    reaction.signature,
  )
}

/** Goes to the whole group, not just the member nudged, so every feed shows it. */
export function broadcastNudge(tags: string[], nudge: GroupNudge): Promise<GroupDelivery[]> {
  return fanOut(
    tags,
    buildGroupNudge({
      groupId: nudge.groupId,
      nudgeId: nudge.id,
      fromTag: nudge.fromTag,
      toTag: nudge.toTag,
      ...(nudge.amount !== undefined ? { amountAtomic: nudge.amount } : {}),
      nudgedAt: nudge.nudgedAt,
      signature: nudge.signature,
    }),
    nudge.signature,
  )
}

export function broadcastGroupPot(tags: string[], pot: GroupPot): Promise<GroupDelivery[]> {
  return fanOut(
    tags,
    buildGroupPot({
      groupId: pot.groupId,
      potFragment: pot.potFragment,
      ...(pot.name ? { name: pot.name } : {}),
      by: pot.by,
      startedAt: pot.startedAt,
      signature: pot.signature,
    }),
    pot.signature,
  )
}
