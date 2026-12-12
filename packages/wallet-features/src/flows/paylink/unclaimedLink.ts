import { FUNDING_STATUS, type FeedItem } from "@obsidion/front-core/headless"

/** A link the user sent and funded that nobody has claimed yet. */
export function isUnclaimedLink(item: FeedItem): boolean {
  return (
    item.kind === "link" &&
    item.paylinkStatus === "awaitingClaim" &&
    FUNDING_STATUS[item.funding] === "success"
  )
}

/**
 * A link the user sent and funded that still holds its funds: nobody has claimed or refunded it,
 * whether it is still claimable or has expired and waits for its reclaim.
 */
export function isOutstandingLink(item: FeedItem): boolean {
  return (
    item.kind === "link" &&
    (item.paylinkStatus === "awaitingClaim" || item.paylinkStatus === "expired") &&
    FUNDING_STATUS[item.funding] === "success"
  )
}

/**
 * A paylink that still holds its funds, or a request nobody has paid. The Paylinks and Requests
 * pages list these; Activity does not.
 */
export function isListedOnItsPage(item: FeedItem): boolean {
  return isOutstandingLink(item) || item.kind === "request"
}
