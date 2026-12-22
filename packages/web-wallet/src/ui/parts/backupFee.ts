import {
  WITHDRAWAL_TERMINAL_PHASES,
  type BackupFee,
  type FundingRecovery,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import type { StatusLabel } from "@obsidion/web-ds"
import { formatUnits } from "viem"
import { recoveryCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import backupFunding from "@obsidion/wallet-features/withdraw/backupFunding.copy"
import { fmt } from "../../lib/fmt"
import rowCopy from "./ActivityRow.copy"
import { toCents, usdFigure } from "./format"
import copy from "@obsidion/wallet-features/withdraw/WithdrawalDetailModal.copy"

export function backupFundingTitle(
  item: { recovery?: FundingRecovery; stopped?: true; added?: true },
  untilAdded: string = rowCopy.counterparty.backupPasskeyFunding,
): string {
  if (item.stopped || (item.recovery && item.recovery.state !== "unread"))
    return backupFunding.recovery.notAdded
  return item.added ? rowCopy.counterparty.backupPasskeyAdded : untilAdded
}

export function backupFeeStatus({
  record,
  added,
  running,
  recovery,
}: {
  record: Pick<WithdrawalRecord, "phase">
  added?: true
  running?: true
  recovery?: FundingRecovery
}): StatusLabel | undefined {
  if (recovery) return recoveryCopy.badge[recovery.state]
  if (record.phase === "failed") return rowCopy.status.failed
  if (added) return undefined
  return running || !WITHDRAWAL_TERMINAL_PHASES.has(record.phase)
    ? rowCopy.status.inProgress
    : undefined
}

export function backupHold(fee: BackupFee, decimals: number): string | undefined {
  return toCents(fee.hold, decimals, false) > 0n
    ? usdFigure(formatUnits(fee.hold, decimals))
    : undefined
}

export function backupHoldLine(fee: BackupFee, decimals: number): string | undefined {
  const amount = backupHold(fee, decimals)
  return amount && fmt(fee.returned ? rowCopy.hold.returned : rowCopy.hold.held, { amount })
}

export function backupNote({
  record,
  fee,
  added,
  running,
  exit,
}: {
  record: Pick<WithdrawalRecord, "phase" | "tokenDecimals">
  fee?: BackupFee
  added?: true
  running?: true
  exit: boolean
}): string | undefined {
  if (record.phase === "failed") return copy.backup.failed
  if (exit) return copy.backup.finishYourself
  const held = fee && !fee.returned ? backupHold(fee, record.tokenDecimals) : undefined
  if (held) return fmt(copy.backup.heldNote, { amount: held })
  if (fee?.returned || added || (!running && WITHDRAWAL_TERMINAL_PHASES.has(record.phase)))
    return undefined
  return copy.backup.adding
}
