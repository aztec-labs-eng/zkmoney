import { isUnpaidRequest, type Feed, type FeedItem, type MoveItem } from "@obsidion/front-core"

export type ActivityChip = "all" | "wallet" | "savings" | "requests"

export type ActivityList =
  | { account: "main"; items: readonly FeedItem[] }
  | { account: "savings"; items: readonly MoveItem[] }

/**
 * What an Activity chip lists. All is Main's feed, unpaid requests included; Wallet drops those;
 * Requests is every unpaid request, read or not; Savings is the Savings account's own feed.
 * `paged`: Main's items as far as the rows read so far reach.
 */
export function selectActivityList(
  feed: Pick<Feed, "items" | "savings">,
  paged: readonly FeedItem[],
  chip: ActivityChip,
): ActivityList {
  if (chip === "savings") return { account: "savings", items: feed.savings.items }
  if (chip === "requests") return { account: "main", items: feed.items.filter(isUnpaidRequest) }
  if (chip === "wallet") return { account: "main", items: paged.filter((i) => !isUnpaidRequest(i)) }
  return { account: "main", items: paged }
}
