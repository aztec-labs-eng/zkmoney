import { PAYLINK_CANCEL_MARGIN_SECONDS } from "@obsidion/core/constants"
import type { LinkFacts, TransactionStatus } from "../../../types/transactions"
import type { PaylinkStatusKind } from "./paylinkStatus"
import { isPaylinkInRefundWindow, linkRefundEligibility } from "./refundParamsFromRow"

export type CreatorLinkAction = "reclaim" | "cancel"

export function canCancelAt(refundableUntil: number, chainNow: number): boolean {
  return chainNow + Number(PAYLINK_CANCEL_MARGIN_SECONDS) < refundableUntil
}

export function paylinkStatusIsUnspent(status: PaylinkStatusKind): boolean {
  return status === "awaitingClaim" || status === "expired"
}

export function isOtherRollupLink(
  row: Pick<LinkFacts, "networkId">,
  network: string | undefined,
): boolean {
  return !!network && !!row.networkId && row.networkId.toLowerCase() !== network.toLowerCase()
}

export function linkMadeBy(
  row: Pick<LinkFacts, "obsidionAccountAddress">,
  account: string,
): boolean {
  const creator = row.obsidionAccountAddress
  return !creator || creator.toLowerCase() === account.toLowerCase()
}

export function isOpenCreatorLink(
  row: LinkFacts,
  status: TransactionStatus,
  account: string,
  network: string | undefined,
): boolean {
  if (!linkMadeBy(row, account)) return false
  if (row.flavor !== "email" && row.flavor !== "direct") return false
  if (isOtherRollupLink(row, network)) return false
  if (status === "pending") return true
  return linkRefundEligibility(row, status, Number.POSITIVE_INFINITY).eligible
}

export type BackupLinkHold =
  | { kind: "creating" }
  | { kind: "token" }
  | { kind: "cancel" }
  | { kind: "expiry"; until: number }

type BackupLink = LinkFacts & { tokenAddress?: string }

export function backupLinkHold(
  link: BackupLink,
  status: TransactionStatus,
  nowSec: number,
  token: string,
): BackupLinkHold | undefined {
  if (status === "pending") return { kind: "creating" }
  if (link.tokenAddress && link.tokenAddress.toLowerCase() !== token.toLowerCase())
    return { kind: "token" }
  const until = link.untilClaimable ?? 0
  const gap = link.refundableUntil == null || link.refundableUntil < until
  if (!gap || nowSec > until) return undefined
  return link.refundableUntil != null && canCancelAt(link.refundableUntil, nowSec)
    ? { kind: "cancel" }
    : { kind: "expiry", until }
}

type ExpiryHold = Extract<BackupLinkHold, { kind: "expiry" }>

export function backupLinks<L extends BackupLink>(
  links: readonly L[],
  statusOf: (link: L) => TransactionStatus,
  opts: { account: string; network: string | undefined; token: string; nowSec: number },
): { open: L[]; claimed: L[]; hold?: BackupLinkHold } {
  const open: L[] = []
  const claimed: L[] = []
  const holds: BackupLinkHold[] = []
  for (const link of links) {
    const status = statusOf(link)
    if (link.isClaimed) {
      if (
        isOpenCreatorLink({ ...link, isClaimed: false }, status, opts.account, opts.network) &&
        (!link.tokenAddress || link.tokenAddress.toLowerCase() === opts.token.toLowerCase())
      )
        claimed.push(link)
      continue
    }
    if (!isOpenCreatorLink(link, status, opts.account, opts.network)) continue
    const hold = backupLinkHold(link, status, opts.nowSec, opts.token)
    if (hold) holds.push(hold)
    else open.push(link)
  }
  const hold =
    holds.find((h) => h.kind === "creating") ??
    holds.find((h) => h.kind === "token") ??
    holds.find((h) => h.kind === "cancel") ??
    holds.filter((h): h is ExpiryHold => h.kind === "expiry").sort((a, b) => b.until - a.until)[0]
  return hold ? { open, claimed, hold } : { open, claimed }
}

export function creatorLinkAction(
  row: LinkFacts,
  status: TransactionStatus,
  opts: {
    nowSec: number
    liveStatus: PaylinkStatusKind
    account?: string
  },
): CreatorLinkAction | null {
  if (!paylinkStatusIsUnspent(opts.liveStatus)) return null
  if (opts.account && !linkMadeBy(row, opts.account)) return null
  if (row.flavor !== "email" && row.flavor !== "direct") return null
  if (!linkRefundEligibility(row, status, opts.nowSec).eligible) return null
  if (isPaylinkInRefundWindow(row, opts.nowSec)) {
    return canCancelAt(row.refundableUntil!, opts.nowSec) ? "cancel" : null
  }
  return "reclaim"
}
