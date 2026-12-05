import type { LinkSipaRead, QueryState } from "@obsidion/front-core/headless"

/** Whether a link can still pay, and if not, why. */
export type LinkSipaStatus = "claimable" | "claimed" | "expired" | "empty"

export function linkSipaStatus(read: LinkSipaRead): LinkSipaStatus {
  if (read.claimed) return "claimed"
  if (read.now >= read.expiry) return "expired"
  if (read.amount === 0n) return "empty"
  return "claimable"
}

/** The link pays for a new account's tag: the claim server takes its ticket and the balance reaches the threshold. */
export function linkBuysTag(read: LinkSipaRead): boolean {
  return read.ticket !== null && read.amount >= BigInt(read.ticket.threshold)
}

/** What a link pays a signup: the tag's fee, and what is left for the balance. Base units. */
export interface LinkSipaSplit {
  amount: bigint
  fee: bigint
  kept: bigint
}

/** The split of a link that can pay a new account's tag now, else undefined. */
export function linkSipaSplit(read: LinkSipaRead | undefined): LinkSipaSplit | undefined {
  if (!read?.ticket || linkSipaStatus(read) !== "claimable" || !linkBuysTag(read)) return undefined
  const fee = BigInt(read.ticket.schedule.fee)
  if (read.amount < fee + BigInt(read.ticket.schedule.minDeposit)) return undefined
  return { amount: read.amount, fee, kept: read.amount - fee }
}

/** The read a page shows: the last good one, kept while it is read again. */
export const shownLinkSipa = (s: QueryState<LinkSipaRead>): LinkSipaRead | undefined =>
  s.status === "ready" ? s.value : undefined

/** The first read failed: there is nothing to show yet. */
export const linkSipaUnread = (s: QueryState<LinkSipaRead>): boolean => s.status === "failed"
