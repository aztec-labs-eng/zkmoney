import type { WithdrawalRecord } from "@obsidion/front-core/headless"

/**
 * This browser's own cash-out of the link `paylinkId` names, if it made one. A `failed` record is
 * not one: the cash-out throws only pre-mine, so the escrow still holds the funds. Nor is a
 * registration burn: the link paid for this wallet's own account.
 */
export const selectLinkWithdrawal = (
  records: readonly WithdrawalRecord[],
  paylinkId: string,
): WithdrawalRecord | undefined =>
  records.find(
    (r) => r.phase !== "failed" && r.intent !== "registration" && r.paylinkId === paylinkId,
  )
