import { FUNDING_STATUS, type FeedItem } from "@obsidion/front-core/headless"

export function isUnclaimedLink(item: FeedItem): boolean {
  return (
    item.kind === "link" &&
    item.paylinkStatus === "awaitingClaim" &&
    FUNDING_STATUS[item.funding] === "success"
  )
}

export function isOutstandingLink(item: FeedItem): boolean {
  return (
    item.kind === "link" &&
    (item.paylinkStatus === "awaitingClaim" || item.paylinkStatus === "expired") &&
    FUNDING_STATUS[item.funding] === "success"
  )
}

export function isUnsettled(item: FeedItem): boolean {
  if (item.kind === "request") return true
  if (item.kind === "link")
    return (
      (item.paylinkStatus === "awaitingClaim" || item.paylinkStatus === "expired") &&
      FUNDING_STATUS[item.funding] !== "failed"
    )
  return item.kind === "tx" && !!item.link && item.pending && item.direction === "in"
}
