import type { WithdrawalRecord } from "@obsidion/front-core/headless"

/**
 * The cash-out of the link `paylinkId` names that this browser holds, if any. A `failed` record is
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

/**
 * Where a cash-out's money went: a recovery pays its L1 recovery target, else the recipient receives
 * it, on a bridge-out's destination chain.
 */
export function withdrawalDestination(
  record: Pick<WithdrawalRecord, "phase" | "recipient" | "recoveryTarget" | "bridgeOut">,
): { recipient: string; bridgeOut?: WithdrawalRecord["bridgeOut"] } {
  const recoveredTo = record.phase === "recovered" ? record.recoveryTarget : undefined
  return recoveredTo
    ? { recipient: recoveredTo }
    : { recipient: record.recipient, bridgeOut: record.bridgeOut }
}

/** A claim receipt's network and transaction. `fundsOn` and `fillOn` are absent for the L1. */
export function claimReceiptChain(record: WithdrawalRecord): {
  fundsOn?: WithdrawalRecord["bridgeOut"]
  txHash?: string
  fillOn?: WithdrawalRecord["bridgeOut"]
} {
  const { bridgeOut } = withdrawalDestination(record)
  const delivered = record.phase === "done"
  // A stalled bridge-out's funds wait on the L1.
  const fundsOn = record.phase === "recoverable" ? undefined : bridgeOut
  if (delivered && bridgeOut?.fillTxHash) {
    return { fundsOn, txHash: bridgeOut.fillTxHash, fillOn: bridgeOut }
  }
  const exit = delivered
    ? record.swapExecuteTxHash
    : record.phase === "recovered"
    ? record.recoveryTxHash
    : undefined
  return { fundsOn, txHash: exit ?? record.finalizeTxHash ?? record.l1TxHash }
}
