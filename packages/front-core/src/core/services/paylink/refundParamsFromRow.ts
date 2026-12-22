import { Fr } from "@aztec-labs/aztec.js/fields"
import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import {
  PaylinkService,
  type CreatedPaylinkParams,
  type PaylinkParams,
  type PaylinkWindow,
} from "@obsidion/sdk"
import { isPaylinkTransaction } from "../../../types"
import type { LinkFacts, PaylinkTransaction, Transaction, TransactionStatus } from "../../../types"

export async function refundParamsFromRow(
  row: Pick<PaylinkTransaction, "paylink" | "fallbackSecret">,
): Promise<PaylinkParams | null> {
  if (!row.paylink || !row.fallbackSecret) return null
  return (await bestEffort("unknown", PaylinkService.parsePaylinkUrl(row.paylink))) ?? null
}

export async function creatorLinksFromRows(
  rows: readonly Transaction[],
): Promise<CreatedPaylinkParams[]> {
  const links: CreatedPaylinkParams[] = []
  for (const row of rows) {
    if (!isPaylinkTransaction(row)) continue
    const params = await refundParamsFromRow(row)
    if (!params) continue
    const fallbackSecret = bestEffortSync<Fr | undefined>(
      "unknown",
      () => Fr.fromString(row.fallbackSecret!),
      undefined,
    )
    if (fallbackSecret) links.push({ ...params, fallbackSecret })
  }
  return links
}

export function paylinkWindows(nowSec: bigint, expirySec: bigint, graceSec: bigint): PaylinkWindow {
  const untilClaimable = nowSec + expirySec
  return { fromClaimable: nowSec + graceSec, untilClaimable, refundableUntil: untilClaimable }
}

export function isPaylinkInRefundWindow(row: LinkFacts, nowSec: number): boolean {
  return row.refundableUntil != null && nowSec <= row.refundableUntil
}

export type PaylinkRefundIneligibleReason =
  | "within-window"
  | "claimed"
  | "refunded"
  | "migrated"
  | "unavailable"

export type PaylinkRefundEligibility = {
  eligible: boolean
  reason?: PaylinkRefundIneligibleReason
}

export function paylinkRefundEligibility(
  row: PaylinkTransaction,
  nowSec: number,
): PaylinkRefundEligibility {
  if (row.emailPaymentAction !== "Pay To Email") return { eligible: false, reason: "unavailable" }
  return linkRefundEligibility(row, row.status, nowSec)
}

export function linkRefundEligibility(
  row: LinkFacts,
  status: TransactionStatus,
  nowSec: number,
): PaylinkRefundEligibility {
  if (status === "failed") return { eligible: false, reason: "unavailable" }
  if (row.isRefunded) return { eligible: false, reason: "refunded" }
  if (row.isClaimed) return { eligible: false, reason: "claimed" }
  if (row.isMigrated) return { eligible: false, reason: "migrated" }
  if (!row.paylink || !row.fallbackSecret || row.untilClaimable == null) {
    return { eligible: false, reason: "unavailable" }
  }
  if (isPaylinkInRefundWindow(row, nowSec) || nowSec > row.untilClaimable) return { eligible: true }
  return { eligible: false, reason: "within-window" }
}
