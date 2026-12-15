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
 * A request or link that has not settled: a request nobody has paid, a paylink sent and not yet
 * claimed or refunded, or a paylink this account is still claiming. Activity leaves these out
 * until they settle; the Requests and Paylinks pages list the open ones.
 */
export function isUnsettled(item: FeedItem): boolean {
  if (item.kind === "request") return true
  if (item.kind === "link")
    return (
      (item.paylinkStatus === "awaitingClaim" || item.paylinkStatus === "expired") &&
      FUNDING_STATUS[item.funding] !== "failed"
    )
  return item.kind === "tx" && !!item.link && item.pending && item.direction === "in"
}
