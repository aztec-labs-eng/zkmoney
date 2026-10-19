/**
 * A group's activity with its pots woven in: the ledger and chat feed, each pot started in the
 * group, and the open pot's proposals still waiting on approvals, in time order.
 */
import type { GroupFeedItem, GroupPot, ReactionSummary } from "@obsidion/front-core"
import type { GroupPotProposalRow } from "./groupPot"

export type GroupChatRow =
  | { kind: "feed"; key: string; at: number; item: GroupFeedItem }
  | { kind: "pot"; key: string; at: number; pot: GroupPot }
  | {
      kind: "proposal"
      key: string
      at: number
      proposal: GroupPotProposalRow
      reactions: ReactionSummary[]
    }

export function groupChatRows(
  feed: GroupFeedItem[],
  pots: GroupPot[],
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
    ...pots.map(
      (pot): GroupChatRow => ({
        kind: "pot",
        key: `pot:${pot.potFragment}`,
        at: pot.startedAt,
        pot,
      }),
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
