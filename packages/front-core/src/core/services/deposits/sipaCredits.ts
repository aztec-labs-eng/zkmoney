import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { SipaDeposit, SIPASweep } from "../../../engine/deposits/sipaDeposits"

export interface SipaCredit {
  record: SipaDeposit
  payment?: string
}

export function sipaPaymentIndex(
  record: Pick<SipaDeposit, "phase" | "inboxIndex" | "claimedInboxIndexes" | "sweeps">,
): string | undefined {
  const index = record.inboxIndex
  if (!index || record.phase === "claimed") return index
  const claimed =
    !!record.claimedInboxIndexes?.includes(index) ||
    !!record.sweeps?.some((sweep) => sweep.inboxIndex === index)
  return claimed ? undefined : index
}

export function isFirstSipaPayment(record: SipaDeposit): boolean {
  const first = record.sweeps?.[0]?.inboxIndex
  return !first || sipaPaymentIndex(record) === first
}

export function sipaCredits(record: SipaDeposit): SipaCredit[] {
  const sweeps = record.sweeps ?? []
  const current = sipaPaymentIndex(record)
  const past = sweeps.filter((sweep) => sweep.inboxIndex !== current)
  if (past.length === 0) return [{ record }]
  const own = sweeps.find((sweep) => sweep.inboxIndex === current)
  return [
    ...past.map((sweep) => ({ payment: sweep.inboxIndex, record: creditOf(record, sweep) })),
    { record: own?.settledAt === undefined ? record : { ...record, startTime: own.settledAt } },
  ]
}

function creditOf(record: SipaDeposit, sweep: SIPASweep): SipaDeposit {
  const decimals = sweep.tokenDecimals ?? DEFAULT_DECIMALS
  const at = sweep.settledAt ?? record.startTime
  return {
    ...record,
    phase: "claimed",
    amountAtomic: sweep.netAmount,
    netAmount: sweep.netAmount,
    fee: sweep.fee,
    tokenAddress: sweep.tokenAddress,
    rowToken: undefined,
    tokenSymbol: sweep.tokenSymbol ?? WALLET_TOKEN_SYMBOL,
    tokenDecimals: decimals,
    fundingTokenSymbol: sweep.fundingTokenSymbol ?? sweep.tokenSymbol,
    inboxIndex: sweep.inboxIndex,
    sweepTxHash: sweep.sweepTxHash,
    recoveryTxHash: undefined,
    claimLanded: undefined,
    pendingSweeps: undefined,
    failure: undefined,
    startTime: at,
    endTime: at,
  }
}
