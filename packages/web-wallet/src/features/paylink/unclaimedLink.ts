import { FUNDING_STATUS, type FeedItem } from "@obsidion/front-core"

/** A link the user sent and funded that nobody has claimed yet. */
export function isUnclaimedLink(item: FeedItem): boolean {
  return (
    item.kind === "link" &&
    item.paylinkStatus === "awaitingClaim" &&
    FUNDING_STATUS[item.funding] === "success"
  )
}
