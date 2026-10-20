/**
 * A group's activity with its pots woven in: the ledger and chat feed, what happened in each pot,
 * and the open pot's proposals still waiting on approvals, in time order.
 */
import type { GroupFeedItem, ReactionSummary } from "@obsidion/front-core"
import type { GroupPotProposalRow } from "./groupPot"
import type { GroupPotEvent } from "./groupPotEvents"

export type GroupChatRow =
  | { kind: "feed"; key: string; at: number; item: GroupFeedItem }
  | { kind: "pot"; key: string; at: number; event: GroupPotEvent }
  | {
      kind: "proposal"
      key: string
      at: number
      proposal: GroupPotProposalRow
      reactions: ReactionSummary[]
    }

export function groupChatRows(
  feed: GroupFeedItem[],
  potEvents: GroupPotEvent[],
  proposals: GroupPotProposalRow[],
  reactions: Map<string, ReactionSummary[]> = new Map(),
): GroupChatRow[] {
  return [
    ...feed.map(
      (item): GroupChatRow => ({
        kind: "feed",
        key: `${item.kind}:${item.id}`,
        at: item.at,
        item,
      }),
    ),
    ...potEvents.map(
      (event): GroupChatRow => ({ kind: "pot", key: `pot:${event.key}`, at: event.at, event }),
    ),
    ...proposals.map(
      (proposal): GroupChatRow => ({
        kind: "proposal",
        key: `proposal:${proposal.hash}`,
        at: proposal.proposedAt,
        proposal,
        reactions: reactions.get(proposal.hash) ?? [],
      }),
    ),
  ].sort((a, b) => a.at - b.at)
}
