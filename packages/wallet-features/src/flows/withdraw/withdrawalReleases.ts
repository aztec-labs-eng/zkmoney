/**
 * What became of a withdrawal and of each of its releases, as its detail sheet and the withdraw
 * status screen tell it. All of it is read off the record: a release that shows no payout is never
 * said to have paid.
 */
import {
  anyReleased,
  receivedFigure,
  sameHash,
  tokenAmount,
  userReleaseSucceeded,
  withdrawalAmounts,
  withdrawalMessages,
  withdrawalOutput,
  type WithdrawalMessage,
  type WithdrawalMessageFields,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { formatUnits, type Address, type Hex } from "viem"
import { WITHDRAWAL_PHASE_COPY } from "../../withdraw/withdrawalPhase"
import copy from "../../withdraw/WithdrawalDetailModal.copy"
import { bridgeOutDecimals } from "./bridgeOutQuote"
import type { WithdrawPlan } from "./withdrawQuoteView"

/** `released` is a release L1 shows, with nothing to say whom it paid. */
export type ReleaseState = "releasing" | "released" | "paid" | "recovered"

/** The L1 txs a message's release is shown by. */
export interface ReleaseTxs {
  /** The one that released it. */
  l1TxHash?: Hex
  /** The one the user sent for it, by a manual release. */
  userTxHash?: Hex
}

/** One release of several, in the words and figures of its rows. */
export interface ReleaseRow extends ReleaseTxs {
  state: ReleaseState
  status: string
  /** What the burn sent to it. */
  amount: string
  /** What it paid, to whomever it paid. */
  payout?: string
  recoveredTo?: Address
}

/**
 * A manual release still `pending` may have been replaced or dropped, and its hash is then the only
 * way to look it up, so the hash is shown beside any other tx that released the message. One that
 * reverted released nothing.
 */
export function releaseTxs(message: WithdrawalMessage): ReleaseTxs {
  const { outcome, manualRelease } = message
  const l1TxHash = outcome?.l1TxHash
  const open = manualRelease?.state === "pending" && !sameHash(manualRelease.hash, l1TxHash)
  return {
    l1TxHash,
    userTxHash: open || userReleaseSucceeded(message) ? manualRelease?.hash : undefined,
  }
}

const stateOf = ({ released, outcome }: WithdrawalMessage): ReleaseState =>
  !released ? "releasing" : !outcome || outcome.kind === "unknown" ? "released" : outcome.kind

const statusOf = (state: ReleaseState, message: WithdrawalMessage): string => {
  switch (state) {
    case "releasing":
      return userReleaseSucceeded(message)
        ? copy.waiting.finalization
        : WITHDRAWAL_PHASE_COPY.finalizing_l1.status
    case "released":
      return copy.released
    case "paid":
      return WITHDRAWAL_PHASE_COPY.done.status
    case "recovered":
      return WITHDRAWAL_PHASE_COPY.recovered.status
  }
}

/**
 * Each release of a burn that sent L1 several messages, in the burn's order. Empty for a burn of
 * one, whose sheet is about its one release, and while there is none to wait for: after the burn
 * failed, and before it mined, unless L1 already shows a release.
 */
export function releaseRows(record: WithdrawalRecord): ReleaseRow[] {
  const messages = withdrawalMessages(record)
  const unmined = record.phase === "submitting" && !anyReleased(record)
  if (messages.length < 2 || unmined || record.phase === "failed") return []
  const symbol = displayTokenSymbol(record.tokenSymbol)
  const figure = (atomic: string) =>
    `${tokenAmount(formatUnits(BigInt(atomic), record.tokenDecimals))} ${symbol}`
  return messages.map((message) => {
    const { amount, outcome } = message
    const state = stateOf(message)
    return {
      ...releaseTxs(message),
      state,
      status: statusOf(state, message),
      amount: amount === undefined ? symbol : figure(amount),
      payout: outcome && outcome.kind !== "unknown" ? figure(outcome.payout) : undefined,
      recoveredTo: outcome?.kind === "recovered" ? outcome.beneficiary : undefined,
    }
  })
}

/** How much of a withdrawal a recovery sent to another address, so its recipient never gets it. */
export function recoveredShare(record: WithdrawalMessageFields): "all" | "part" | undefined {
  const messages = withdrawalMessages(record)
  const recovered = messages.filter(({ outcome }) => outcome?.kind === "recovered")
  if (!recovered.length) return undefined
  return recovered.length === messages.length ? "all" : "part"
}

/** The fee and the net a direct withdrawal's sheet names, in whole units of its token. */
export interface WithdrawalBreakdown {
  fee: string
  net: string
  /** The net arrived. Else it is what the burn was planned to pay. */
  received: boolean
}

/**
 * Undefined where the sheet names neither. A recovery pays no relayer tip and pays another address,
 * so where it took any of the withdrawal the planned fee and net are both wrong. A registration's
 * burn pays an address that is swept for the name, so there is no recipient to name a net for.
 */
export function selectWithdrawalBreakdown(
  record: WithdrawalRecord,
  intent: WithdrawalRecord["intent"],
): WithdrawalBreakdown | undefined {
  if (withdrawalOutput(record) || intent === "migration" || intent === "registration")
    return undefined
  if (record.phase === "failed" || record.phase === "recovered" || recoveredShare(record))
    return undefined
  const { feeKnown, netAtomic, feeDisplay, netDisplay } = withdrawalAmounts(record)
  if (!feeKnown || netAtomic === 0n) return undefined
  const received = receivedFigure(record)
  return {
    fee: feeDisplay,
    net: received ? formatUnits(received.atomic, received.decimals) : netDisplay,
    received: received !== undefined,
  }
}

/** How a withdrawal ended, as its status screen tells it, and before that what the quote expects. */
export interface WithdrawalCompletion {
  ended: boolean
  /** How much of it a recovery sent to another address, which leaves no figure to name. */
  recovered?: "all" | "part"
  /** What arrived, in base units of the coin. */
  atomic: bigint
  decimals: number
  /** The figure is only the quote's. */
  estimated: boolean
  /** The gas share: as quoted, left in the coin, or the wei of ETH it bought. Unset without one. */
  gas?: "quoted" | "skipped" | bigint
}

/** `plan` is what the user confirmed. */
export function selectWithdrawalCompletion(
  record: WithdrawalRecord | undefined,
  plan: WithdrawPlan,
): WithdrawalCompletion {
  const { route } = plan
  const direct = route.kind === "direct"
  // Any other withdrawal names its recovery on its detail sheet.
  const recovered = record && direct ? recoveredShare(record) : undefined
  const delivered = record?.stablecoinPayout?.gasDelivered
  // A skipped gas share arrived on the route, so the quote undercounts it.
  const paid = record && (direct || delivered === "0") ? receivedFigure(record) : undefined
  const filled = record?.bridgeOut?.filledAmount
  const fill =
    route.kind === "bridge" && filled !== undefined
      ? {
          atomic: BigInt(filled),
          decimals: bridgeOutDecimals(route.choice.token, route.choice.chain.chainId),
        }
      : undefined
  const arrived = paid ?? fill
  return {
    ended: record?.phase === "done" || (record?.phase === "recovered" && recovered !== undefined),
    recovered,
    ...(arrived ?? { atomic: plan.receivedAtomic, decimals: plan.receivedDecimals }),
    estimated: arrived === undefined,
    gas:
      plan.gasAtomic === 0n
        ? undefined
        : delivered === undefined
        ? "quoted"
        : delivered === "0"
        ? "skipped"
        : BigInt(delivered),
  }
}
