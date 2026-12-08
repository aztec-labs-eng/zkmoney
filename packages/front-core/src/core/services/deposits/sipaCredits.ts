import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  sipaSweepParts,
  sipaSweeps,
  type SipaDeposit,
  type SIPASweep,
} from "../../../engine/deposits/sipaDeposits"

/** One payment an address took: the record as it reads for that payment. */
export interface SipaCredit {
  record: SipaDeposit
  /** The inbox index of the sweep of a past payment split out of the record; absent on its own view. */
  payment?: string
}

/**
 * The inbox index of the sweep the record's own fields describe. None while its payment has no
 * sweep yet: an address paid again keeps its last claimed index until the new payment is swept. A
 * sweep in several parts is in flight until each part is claimed.
 */
export function sipaPaymentIndex(
  record: Pick<
    SipaDeposit,
    "phase" | "inboxIndex" | "claimedInboxIndexes" | "sweeps" | "pendingSweeps"
  >,
): string | undefined {
  const index = record.inboxIndex
  if (!index || record.phase === "claimed") return index
  const claimed =
    !!record.claimedInboxIndexes?.includes(index) ||
    !!record.sweeps?.some((sweep) => sweep.inboxIndex === index)
  const parts = sipaSweepParts(record, index)
  const inFlight = !!record.pendingSweeps?.some(
    (sweep) => sweep.inboxIndex !== index && parts.has(sweep.inboxIndex),
  )
  return claimed && !inFlight ? undefined : index
}

/** Whether `record` reads as its address's first payment, the one any registration fee came out of. */
export function isFirstSipaPayment(record: SipaDeposit): boolean {
  const first = record.sweeps?.[0]?.inboxIndex
  return !first || sipaSweepParts(record, sipaPaymentIndex(record)).has(first)
}

/**
 * The payments a SIPA record stands for, in payment order. An address can be paid again once its
 * sweep is claimed, and each claimed sweep is in the record's ledger: the record reads as its latest
 * or in-flight payment, and every other claimed sweep as a claimed payment of its own, whatever parts
 * it was credited in. The claimed payments of an address paid more than once are dated by their
 * sweeps, which every device reads alike.
 */
export function sipaCredits(record: SipaDeposit): SipaCredit[] {
  const current = sipaPaymentIndex(record)
  const parts = sipaSweepParts(record, current)
  const past = sipaSweeps(record.sweeps ?? []).filter(
    (sweep) => !sweep.some((part) => parts.has(part.inboxIndex)),
  )
  if (past.length === 0) return [{ record }]
  const own = record.sweeps?.find((sweep) => sweep.inboxIndex === current)
  return [
    ...past.map((sweep) => {
      const latest = sweep.at(-1)!
      return { payment: latest.inboxIndex, record: creditOf(record, latest) }
    }),
    { record: own?.settledAt === undefined ? record : { ...record, startTime: own.settledAt } },
  ]
}

/**
 * A past payment: the record as it read once `sweep`, its sweep's latest part, was claimed. A sweep
 * that names no token credited the wallet token, whatever the record's later funding names, ETH
 * included.
 */
function creditOf(record: SipaDeposit, sweep: SIPASweep): SipaDeposit {
  const decimals = sweep.tokenDecimals ?? DEFAULT_DECIMALS
  const at = sweep.settledAt ?? record.startTime
  return {
    ...record,
    phase: "claimed",
    amount: formatUnits(BigInt(sweep.netAmount), decimals),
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
