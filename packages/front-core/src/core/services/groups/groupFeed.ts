/**
 * A group's activity as one time-ordered list: chat lines, costs, retractions, settle-up rounds,
 * paid edges and nudges, each carrying the reactions aimed at it. Pure, so every screen and every
 * device orders the same rows the same way.
 */

import type { GroupChatView, GroupLedgerView } from "../../storages/GroupLedgerStore.js"
import {
  GROUP_REACTION_SYMBOL_ORDER,
  compareTags,
  normalizeGroupTag,
  reactionSlot,
  reactionSupersedes,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupMessage,
  type GroupNudge,
  type GroupReaction,
  type GroupReactionSymbol,
  type GroupSettledEdge,
  type GroupSettlementRound,
} from "./ledgerTypes.js"
import { settledEdgeKey } from "./settlementPlan.js"

/** One symbol's live reactions on one target. */
export interface ReactionSummary {
  symbol: GroupReactionSymbol
  count: number
  /** Normalized tags, sorted. */
  by: string[]
  /** The viewer is one of `by`. */
  mine: boolean
}

interface FeedBase {
  /** What a reaction addresses: the message, nudge or expense id, or the round id. */
  id: string
  at: number
  reactions: ReactionSummary[]
}

export type GroupFeedItem =
  | (FeedBase & { kind: "message"; message: GroupMessage })
  | (FeedBase & { kind: "expense"; expense: GroupExpense; voided: boolean })
  | (FeedBase & { kind: "void"; entry: GroupExpenseVoid; expense: GroupExpense })
  | (FeedBase & { kind: "round"; round: GroupSettlementRound })
  | (FeedBase & { kind: "settled"; edge: GroupSettledEdge })
  | (FeedBase & { kind: "nudge"; nudge: GroupNudge })

/** Per target id, the live symbols in display order. Removed and zero-count symbols are absent. */
export function aggregateReactions(
  reactions: GroupReaction[],
  myTag?: string,
): Map<string, ReactionSummary[]> {
  const me = normalizeGroupTag(myTag)
  const live = new Map<string, Map<GroupReactionSymbol, Set<string>>>()
  for (const reaction of latestReactions(reactions)) {
    if (reaction.action !== "add") continue
    const symbols = live.get(reaction.targetId) ?? new Map<GroupReactionSymbol, Set<string>>()
    live.set(reaction.targetId, symbols)
    const by = symbols.get(reaction.symbol) ?? new Set<string>()
    symbols.set(reaction.symbol, by)
    by.add(normalizeGroupTag(reaction.reactedBy))
  }

  const out = new Map<string, ReactionSummary[]>()
  for (const [targetId, symbols] of live) {
    out.set(
      targetId,
      GROUP_REACTION_SYMBOL_ORDER.flatMap((symbol) => {
        const by = [...(symbols.get(symbol) ?? [])].sort(compareTags)
        if (by.length === 0) return []
        return [{ symbol, count: by.length, by, mine: me.length > 0 && by.includes(me) }]
      }),
    )
  }
  return out
}

function latestReactions(reactions: GroupReaction[]): GroupReaction[] {
  const slots = new Map<string, GroupReaction>()
  for (const reaction of reactions) {
    const held = slots.get(reactionSlot(reaction))
    if (!held || reactionSupersedes(reaction, held)) slots.set(reactionSlot(reaction), reaction)
  }
  return [...slots.values()]
}

/** Same-instant rows keep the order a reader expects: what happened, then what answered it. */
const KIND_ORDER: Record<GroupFeedItem["kind"], number> = {
  expense: 0,
  void: 1,
  round: 2,
  settled: 3,
  nudge: 4,
  message: 5,
}

/** Oldest first. */
export function buildGroupFeed(
  ledger: GroupLedgerView,
  chat: GroupChatView,
  myTag?: string,
): GroupFeedItem[] {
  const reactions = aggregateReactions(chat.reactions, myTag)
  const on = (id: string) => reactions.get(id) ?? []
  const roundAt = new Map(ledger.rounds.map((round) => [round.round, round.proposedAt]))

  const items: GroupFeedItem[] = [
    ...chat.messages.map(
      (message): GroupFeedItem => ({
        kind: "message",
        id: message.id,
        at: message.sentAt,
        reactions: on(message.id),
        message,
      }),
    ),
    ...ledger.expenses.map(
      (expense): GroupFeedItem => ({
        kind: "expense",
        id: expense.id,
        at: expense.recordedAt,
        reactions: on(expense.id),
        expense,
        voided: false,
      }),
    ),
    ...ledger.voided.map(
      (expense): GroupFeedItem => ({
        kind: "expense",
        id: expense.id,
        at: expense.recordedAt,
        reactions: on(expense.id),
        expense,
        voided: true,
      }),
    ),
    ...ledger.rounds.map(
      (round): GroupFeedItem => ({
        kind: "round",
        id: round.round,
        at: round.proposedAt,
        reactions: on(round.round),
        round,
      }),
    ),
    ...ledger.settled.map((edge): GroupFeedItem => {
      const id = settledEdgeKey({ round: edge.round ?? "", ...edge })
      // An unstamped edge sits with its round rather than at the top of the feed.
      const at = edge.settledAt ?? roundAt.get(edge.round ?? "") ?? 0
      return { kind: "settled", id, at, reactions: on(id), edge }
    }),
    ...chat.nudges.map(
      (nudge): GroupFeedItem => ({
        kind: "nudge",
        id: nudge.id,
        at: nudge.nudgedAt,
        reactions: on(nudge.id),
        nudge,
      }),
    ),
  ]

  const voidedById = new Map(ledger.voided.map((expense) => [expense.id, expense]))
  for (const entry of ledger.voids) {
    const expense = voidedById.get(entry.expenseId)
    // Only the recorder's own void retracts, so only that one is shown.
    if (!expense || normalizeGroupTag(expense.recordedBy) !== normalizeGroupTag(entry.recordedBy)) {
      continue
    }
    const id = `void:${entry.expenseId}`
    items.push({
      kind: "void",
      id,
      at: entry.voidedAt ?? expense.recordedAt,
      reactions: on(id),
      entry,
      expense,
    })
  }

  return items.sort(
    (a, b) =>
      a.at - b.at ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}
